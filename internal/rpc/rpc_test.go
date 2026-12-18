//go:build !windows

package rpc

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"
)

func TestFrameDecoderStrictLFAndOOMRecovery(t *testing.T) {
	// CR inside JSON string or standalone '\r' must NOT split a frame; only '\n' splits.
	input := strings.Join([]string{
		`{"type":"a","v":"hello\rworld"}` + "\n",
		`{"type":"oversized","pad":"` + strings.Repeat("x", 200) + `"}` + "\n",
		`{"type":"after_oversized"}` + "\n",
	}, "")

	dec := NewFrameDecoder(strings.NewReader(input), 128)

	f1, err := dec.Next()
	if err != nil {
		t.Fatalf("frame 1 failed: %v", err)
	}
	if string(f1) != `{"type":"a","v":"hello\rworld"}` {
		t.Fatalf("unexpected frame 1: %q", string(f1))
	}

	_, err = dec.Next()
	if !errors.Is(err, ErrFrameTooLarge) {
		t.Fatalf("expected ErrFrameTooLarge, got %v", err)
	}

	// Decoder must recover cleanly on the next frame after draining the oversized line.
	f3, err := dec.Next()
	if err != nil {
		t.Fatalf("frame 3 failed: %v", err)
	}
	if string(f3) != `{"type":"after_oversized"}` {
		t.Fatalf("unexpected frame 3: %q", string(f3))
	}
}

func TestFrameDecoderChunkReassemblyAndErrors(t *testing.T) {
	payload := []byte(`{"type":"big","data":"` + strings.Repeat("abc123", 20) + `"}`)
	mid := len(payload) / 2
	c0, _ := json.Marshal(map[string]any{
		"type":       "rpc_chunk",
		"chunkId":    "chk_1",
		"index":      0,
		"count":      2,
		"byteLength": len(payload),
		"data":       base64.StdEncoding.EncodeToString(payload[:mid]),
	})
	c1, _ := json.Marshal(map[string]any{
		"type":       "rpc_chunk",
		"chunkId":    "chk_1",
		"index":      1,
		"count":      2,
		"byteLength": len(payload),
		"data":       base64.StdEncoding.EncodeToString(payload[mid:]),
	})
	badOutOfOrder, _ := json.Marshal(map[string]any{
		"type":       "rpc_chunk",
		"chunkId":    "chk_2",
		"index":      1,
		"count":      2,
		"byteLength": 10,
		"data":       base64.StdEncoding.EncodeToString([]byte("12345")),
	})

	var buf bytes.Buffer
	buf.Write(c0)
	buf.WriteByte('\n')
	buf.Write(c1)
	buf.WriteByte('\n')
	buf.Write(badOutOfOrder)
	buf.WriteByte('\n')

	dec := NewFrameDecoder(&buf, DefaultMaxFrameBytes)

	got, err := dec.Next()
	if err != nil {
		t.Fatalf("reassembled frame failed: %v", err)
	}
	if !bytes.Equal(got, payload) {
		t.Fatalf("reassembled mismatch: got %q want %q", got, payload)
	}

	_, err = dec.Next()
	if !errors.Is(err, ErrInvalidChunk) {
		t.Fatalf("expected ErrInvalidChunk, got %v", err)
	}
}

func TestProcessPairingTimeoutsAndStopWorkKillTree(t *testing.T) {
	tmp := t.TempDir()
	childPIDFile := filepath.Join(tmp, "grandchild.pid")
	scriptPath := filepath.Join(tmp, "fake_rpc.py")
	script := `#!/usr/bin/env python3
import json, subprocess, sys, time

child_pid_file = sys.argv[1]
for raw in sys.stdin:
    if raw.endswith("\r\n"):
        sys.stderr.write("unexpected CRLF\n")
        sys.exit(2)
    msg = json.loads(raw)
    t = msg.get("type")
    rid = msg.get("id")
    if t == "ping_ok":
        print(json.dumps({"type": "event_hello", "n": 1}), flush=True)
        print(json.dumps({"type": "response", "id": rid, "command": t, "success": True, "data": {"ok": True}}), flush=True)
    elif t == "slow_control":
        time.sleep(2.0)
        print(json.dumps({"type": "response", "id": rid, "command": t, "success": True}), flush=True)
    elif t == "long_prompt":
        time.sleep(0.35)
        print(json.dumps({"type": "response", "id": rid, "command": t, "success": True, "data": {"disposition": "started"}}), flush=True)
    elif t == "spawn_stuck_tree":
        p = subprocess.Popen(["sleep", "60"])
        with open(child_pid_file, "w") as f:
            f.write(str(p.pid))
        print(json.dumps({"type": "response", "id": rid, "command": t, "success": True}), flush=True)
    elif t == "abort":
        # Intentionally hang to test StopWork timeout escalation -> SIGKILL -pgid
        time.sleep(60)
`
	if err := os.WriteFile(scriptPath, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}

	var mu sync.Mutex
	var events []string
	var exitCalled bool
	var exitTimedOut bool

	proc, err := Start(LaunchConfig{
		Command: "python3",
		Args:    []string{scriptPath, childPIDFile},
		Cwd:     tmp,
		OnEvent: func(frame json.RawMessage) {
			mu.Lock()
			events = append(events, string(frame))
			mu.Unlock()
		},
		OnExit: func(_ error, stopTimedOut bool) {
			mu.Lock()
			exitCalled = true
			exitTimedOut = stopTimedOut
			mu.Unlock()
		},
	})
	if err != nil {
		t.Fatalf("start fake rpc: %v", err)
	}
	defer proc.Close()

	ctx := context.Background()
	data, err := proc.Request(ctx, map[string]any{"type": "ping_ok"}, 5*time.Second)
	if err != nil {
		t.Fatalf("ping_ok failed: %v", err)
	}
	var pingRes struct {
		OK bool `json:"ok"`
	}
	if err := json.Unmarshal(data, &pingRes); err != nil || !pingRes.OK {
		t.Fatalf("unexpected ping_ok data: %s (err=%v)", string(data), err)
	}

	// Control timeout should fire before 2s sleep completes.
	_, err = proc.Request(ctx, map[string]any{"type": "slow_control"}, 120*time.Millisecond)
	if err == nil || !strings.Contains(err.Error(), "timed out") {
		t.Fatalf("expected timeout error, got %v", err)
	}

	// NoTimeout should allow long command to finish even though control timeout was tiny.
	data, err = proc.Request(ctx, map[string]any{"type": "long_prompt"}, NoTimeout)
	if err != nil {
		t.Fatalf("long_prompt failed: %v", err)
	}
	if !strings.Contains(string(data), "started") {
		t.Fatalf("unexpected long_prompt data: %s", string(data))
	}

	// Spawn grandchild process, then trigger hanging abort with short StopWork timeout.
	if _, err := proc.Request(ctx, map[string]any{"type": "spawn_stuck_tree"}, 5*time.Second); err != nil {
		t.Fatalf("spawn_stuck_tree failed: %v", err)
	}
	pidBytes, err := os.ReadFile(childPIDFile)
	if err != nil {
		t.Fatalf("read grandchild pid: %v", err)
	}
	grandchildPID, err := strconv.Atoi(strings.TrimSpace(string(pidBytes)))
	if err != nil {
		t.Fatalf("parse grandchild pid: %v", err)
	}

	err = proc.StopWork(ctx, map[string]any{"type": "abort"}, 250*time.Millisecond)
	if !errors.Is(err, ErrStopTimedOut) {
		t.Fatalf("expected ErrStopTimedOut, got %v", err)
	}

	// Wait briefly for OS to reap the SIGKILLed grandchild.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(grandchildPID, 0); errors.Is(err, syscall.ESRCH) {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	if err := syscall.Kill(grandchildPID, 0); !errors.Is(err, syscall.ESRCH) {
		t.Fatalf("grandchild pid %d still alive after process group SIGKILL (err=%v)", grandchildPID, err)
	}

	<-proc.Done()
	mu.Lock()
	defer mu.Unlock()
	if len(events) == 0 {
		t.Fatalf("expected at least one broadcast event")
	}
	if !exitCalled || !exitTimedOut {
		t.Fatalf("expected OnExit(stopTimedOut=true), got called=%v timedOut=%v", exitCalled, exitTimedOut)
	}
	_ = fmt.Sprint(events)
}
