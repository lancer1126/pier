//go:build !windows

package hub

import (
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

func TestWSLLaunchScriptDoesNotKillSelfAndReplacesStale(t *testing.T) {
	tmpHome := t.TempDir()
	pierDir := filepath.Join(tmpHome, ".local", "share", "pier")
	if err := os.MkdirAll(pierDir, 0o755); err != nil {
		t.Fatal(err)
	}

	// Fake pierd executables for old and new build hashes.
	oldBin := filepath.Join(pierDir, "pierd-oldhash")
	newBin := filepath.Join(pierDir, "pierd-newhash")
	fakeScript := "#!/bin/sh\nexec sleep 30\n"
	if err := os.WriteFile(oldBin, []byte(fakeScript), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(newBin, []byte(fakeScript), 0o755); err != nil {
		t.Fatal(err)
	}

	const testPort = 19987
	tokRel := "$HOME/.local/share/pier/bridge-19987.token"
	pidRel := "$HOME/.local/share/pier/bridge-19987.pid"
	logPath := filepath.Join(tmpHome, "pierd-19987.log")

	runLaunch := func(binRel, hash string) int {
		script := buildWSLLaunchScript("tok-"+hash, tokRel, pidRel, binRel, testPort, hash, logPath)
		cmd := exec.Command("bash", "-s")
		cmd.Stdin = strings.NewReader(script)
		cmd.Env = append(os.Environ(), "HOME="+tmpHome)
		out, err := cmd.CombinedOutput()
		if err != nil {
			t.Fatalf("launch script (%s) failed: %v (output: %s)", hash, err, string(out))
		}
		rawPID, err := os.ReadFile(filepath.Join(pierDir, "bridge-19987.pid"))
		if err != nil {
			t.Fatalf("read pid file: %v", err)
		}
		pid, err := strconv.Atoi(strings.TrimSpace(string(rawPID)))
		if err != nil || pid <= 0 {
			t.Fatalf("invalid pid %q", string(rawPID))
		}
		return pid
	}

	// 1. Fresh start must succeed without self-killing bash -lc.
	pid1 := runLaunch("$HOME/.local/share/pier/pierd-oldhash", "oldhash")
	defer func() { _ = syscall.Kill(pid1, syscall.SIGKILL) }()

	if err := syscall.Kill(pid1, 0); err != nil {
		t.Fatalf("expected initial fake pierd pid %d to be alive: %v", pid1, err)
	}

	// 2. Upgrade launch must stop old pid1 and start new pid2 without self-killing.
	pid2 := runLaunch("$HOME/.local/share/pier/pierd-newhash", "newhash")
	defer func() { _ = syscall.Kill(pid2, syscall.SIGKILL) }()

	if pid2 == pid1 {
		t.Fatalf("expected new pid different from old pid %d", pid1)
	}
	if err := syscall.Kill(pid2, 0); err != nil {
		t.Fatalf("expected upgraded fake pierd pid %d to be alive: %v", pid2, err)
	}

	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		if err := syscall.Kill(pid1, 0); err != nil {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	if err := syscall.Kill(pid1, 0); err == nil {
		t.Fatalf("expected stale fake pierd pid %d to be terminated on upgrade", pid1)
	}
}
