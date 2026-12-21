package pi

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"pier/internal/protocol"
	"pier/internal/provider"
)

func TestResolveSessionsDirPrecedence(t *testing.T) {
	tmp := t.TempDir()
	home := filepath.Join(tmp, "home")
	project := filepath.Join(tmp, "proj")
	agentDir := filepath.Join(home, ".pi", "agent")
	_ = os.MkdirAll(agentDir, 0o755)
	_ = os.MkdirAll(filepath.Join(project, ".pi"), 0o755)

	// 1. Default ~/.pi/agent/sessions
	got := ResolveSessionsDir(project, ScannerConfig{HomeDir: home, Env: func(string) string { return "" }})
	want := filepath.Join(agentDir, "sessions")
	if got != want {
		t.Fatalf("default dir: got %q want %q", got, want)
	}

	// 2. <agentDir>/settings.json sessionDir
	_ = os.WriteFile(filepath.Join(agentDir, "settings.json"), []byte(`{"sessionDir":"~/global-sessions"}`), 0o644)
	got = ResolveSessionsDir(project, ScannerConfig{HomeDir: home, Env: func(string) string { return "" }})
	if got != filepath.Join(home, "global-sessions") {
		t.Fatalf("global settings dir: got %q", got)
	}

	// 3. Project .pi/settings.json overrides global
	_ = os.WriteFile(filepath.Join(project, ".pi", "settings.json"), []byte(`{"sessionDir":"./local-sessions"}`), 0o644)
	got = ResolveSessionsDir(project, ScannerConfig{HomeDir: home, Env: func(string) string { return "" }})
	if got != filepath.Join(project, "local-sessions") {
		t.Fatalf("project settings dir: got %q", got)
	}

	// 4. PI_CODING_AGENT_SESSION_DIR overrides settings.json
	got = ResolveSessionsDir(project, ScannerConfig{
		HomeDir: home,
		Env: func(k string) string {
			if k == "PI_CODING_AGENT_SESSION_DIR" {
				return filepath.Join(tmp, "env-sessions")
			}
			return ""
		},
	})
	if got != filepath.Join(tmp, "env-sessions") {
		t.Fatalf("env session dir: got %q", got)
	}
}

func TestScanHistoryHeadTailAndExtendedPreview(t *testing.T) {
	tmp := t.TempDir()
	sessDir := filepath.Join(tmp, "sessions", "--proj--")
	_ = os.MkdirAll(sessDir, 0o755)

	// Create a file whose system prompt exceeds 64KB before first user message,
	// plus a tail session_info title and model_change.
	hugeSys := strings.Repeat("S", 70*1024)
	lines := []string{
		`{"type":"session","version":3,"id":"sess-big","timestamp":"2026-12-18T01:00:00Z","cwd":"/home/projects/pier"}`,
		`{"type":"model_change","id":"m1","parentId":null,"provider":"anthropic","modelId":"claude-sonnet-4"}`,
		`{"type":"thinking_level_change","id":"t1","parentId":"m1","thinkingLevel":"high"}`,
		`{"type":"message","id":"sys1","parentId":"t1","message":{"role":"system","content":"` + hugeSys + `"}}`,
		`{"type":"message","id":"u1","parentId":"sys1","timestamp":"2026-12-18T01:01:00Z","message":{"role":"user","content":[{"type":"text","text":"First prompt after big system"}]}}`,
		`{"type":"message","id":"u2","parentId":"u1","timestamp":"2026-12-18T02:05:00Z","message":{"role":"user","content":"Latest follow-up question"}}`,
		`{"type":"session_info","name":"Final Renamed Title"}`,
	}
	fPath := filepath.Join(sessDir, "big.jsonl")
	if err := os.WriteFile(fPath, []byte(strings.Join(lines, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}

	got, err := ScanHistorySessions("/home/projects/pier", 10, ScannerConfig{SessionDir: filepath.Join(tmp, "sessions")})
	if err != nil {
		t.Fatalf("ScanHistorySessions failed: %v", err)
	}
	if len(got) != 1 {
		t.Fatalf("expected 1 session, got %d", len(got))
	}
	s := got[0]
	if s.ID != "sess-big" || s.Title != "Final Renamed Title" {
		t.Fatalf("unexpected id/title: %+v", s)
	}
	if s.FirstPromptPreview != "First prompt after big system" {
		t.Fatalf("expected extended head scan to find first prompt, got %q", s.FirstPromptPreview)
	}
	if s.LastPromptPreview != "Latest follow-up question" {
		t.Fatalf("unexpected last prompt: %q", s.LastPromptPreview)
	}
	if s.Model != "anthropic/claude-sonnet-4" || s.ThinkingLevel != "high" {
		t.Fatalf("unexpected model/thinking: %+v", s)
	}
}

func TestReadTranscriptActiveBranchAndLegacyV1(t *testing.T) {
	// Branched tree: root -> u1 -> a1 -> u2_abandoned
	//                          \-> u2_active -> a2_active (last entry in file)
	tree := strings.Join([]string{
		`{"type":"session","version":3,"id":"s-tree","cwd":"/work"}`,
		`{"type":"model_change","id":"m1","parentId":null}`,
		`{"type":"message","id":"sys","parentId":"m1","message":{"role":"system","content":"secret"}}`,
		`{"type":"message","id":"u1","parentId":"sys","message":{"role":"user","content":"root question"}}`,
		`{"type":"message","id":"a1","parentId":"u1","message":{"role":"assistant","content":[{"type":"thinking","thinking":"hmm"},{"type":"text","text":"first reply"}]}}`,
		`{"type":"message","id":"u2_old","parentId":"a1","message":{"role":"user","content":"abandoned branch"}}`,
		`{"type":"session_info","name":"Title without id"}`,
		`{"type":"message","id":"u2_new","parentId":"a1","message":{"role":"user","content":"active branch question"}}`,
		`{"type":"message","id":"a2_new","parentId":"u2_new","message":{"role":"assistant","provider":"magpie","model":"deepseek-flash","usage":{"input":427,"output":206,"cacheRead":51968,"cacheWrite":0,"totalTokens":52601},"content":[{"type":"text","text":"active answer"}]}}`,
	}, "\n")

	msgs, err := ReadTranscript(strings.NewReader(tree))
	if err != nil {
		t.Fatalf("ReadTranscript tree failed: %v", err)
	}
	if len(msgs) != 4 {
		t.Fatalf("expected 4 displayable messages on active branch, got %d: %+v", len(msgs), msgs)
	}
	if msgs[2].Content[0].Text != "active branch question" || msgs[3].Content[0].Text != "active answer" {
		t.Fatalf("active branch mismatch: %+v", msgs)
	}
	if msgs[3].Usage == nil || msgs[3].Usage.TotalTokens != 52601 || msgs[3].Usage.CacheRead != 51968 || msgs[3].Usage.Input != 427 || msgs[3].Usage.Output != 206 {
		t.Fatalf("unexpected parsed usage: %+v", msgs[3].Usage)
	}

	// Legacy v1 linear format (no id/parentId)
	legacy := strings.Join([]string{
		`{"type":"session","version":1,"id":"s-v1","cwd":"/work"}`,
		`{"type":"message","message":{"role":"user","content":"legacy hi"}}`,
		`{"type":"message","message":{"role":"compactionSummary","summary":"skip me"}}`,
		`{"type":"message","message":{"role":"assistant","content":[{"type":"text","text":"legacy ok"}]}}`,
	}, "\n")
	msgsV1, err := ReadTranscript(strings.NewReader(legacy))
	if err != nil {
		t.Fatalf("ReadTranscript v1 failed: %v", err)
	}
	if len(msgsV1) != 2 || msgsV1[0].Content[0].Text != "legacy hi" || msgsV1[1].Content[0].Text != "legacy ok" {
		t.Fatalf("unexpected v1 messages: %+v", msgsV1)
	}
}

func TestHelperFakePiProcess(t *testing.T) {
	logPath := os.Getenv("PIER_TEST_FAKE_PI_LOG")
	if logPath == "" {
		return
	}

	state := map[string]any{
		"model":               map[string]any{"provider": "test", "id": "text-only", "input": []string{"text"}},
		"thinkingLevel":       "medium",
		"isStreaming":         false,
		"isCompacting":        false,
		"sessionFile":         "",
		"sessionId":           "pi-sess-1",
		"messageCount":        0,
		"pendingMessageCount": 0,
	}

	writeJSON := func(v any) {
		b, _ := json.Marshal(v)
		_, _ = os.Stdout.Write(append(b, '\n'))
	}
	appendLog := func(v any) {
		f, err := os.OpenFile(logPath, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
		if err != nil {
			return
		}
		defer f.Close()
		b, _ := json.Marshal(v)
		_, _ = f.Write(append(b, '\n'))
	}

	scanner := bufio.NewScanner(os.Stdin)
	scanner.Buffer(make([]byte, 64*1024), 4*1024*1024)
	for scanner.Scan() {
		raw := strings.TrimSpace(scanner.Text())
		if raw == "" {
			continue
		}
		var msg map[string]any
		if err := json.Unmarshal([]byte(raw), &msg); err != nil {
			continue
		}
		appendLog(msg)
		typ, _ := msg["type"].(string)
		rid := msg["id"]
		switch typ {
		case "get_state":
			writeJSON(map[string]any{"type": "response", "id": rid, "command": typ, "success": true, "data": state})
		case "get_session_stats":
			writeJSON(map[string]any{
				"type": "response", "id": rid, "command": typ, "success": true,
				"data": map[string]any{"contextUsage": map[string]any{"tokens": 1200, "contextWindow": 200000, "percent": 0.6}},
			})
		case "get_available_models":
			writeJSON(map[string]any{
				"type": "response", "id": rid, "command": typ, "success": true,
				"data": map[string]any{"models": []map[string]any{
					{"provider": "test", "id": "text-only", "input": []string{"text"}},
					{"provider": "test", "id": "vision-model", "input": []string{"text", "image"}},
				}},
			})
		case "get_commands":
			writeJSON(map[string]any{
				"type": "response", "id": rid, "command": typ, "success": true,
				"data": map[string]any{"commands": []map[string]any{
					{"name": "compact", "description": "Compact context", "source": "extension"},
				}},
			})
		case "set_model":
			if msg["modelId"] == "vision-model" {
				state["model"] = map[string]any{"provider": "test", "id": "vision-model", "input": []string{"text", "image"}}
			}
			writeJSON(map[string]any{"type": "response", "id": rid, "command": typ, "success": true})
		case "prompt":
			writeJSON(map[string]any{"type": "agent_start"})
			writeJSON(map[string]any{"type": "extension_ui_request", "id": "ui-1", "method": "confirm", "title": "Proceed?"})
			writeJSON(map[string]any{"type": "extension_ui_request", "id": "ui-w1", "method": "setWidget", "widgetKey": "web-activity", "widgetLines": []string{"searching"}})
			writeJSON(map[string]any{"type": "extension_ui_request", "id": "ui-s1", "method": "setStatus", "statusKey": "net", "statusText": "ok"})
			writeJSON(map[string]any{"type": "message_start", "message": map[string]any{"role": "assistant", "content": []any{}}})
			writeJSON(map[string]any{"type": "message_update", "assistantMessageEvent": map[string]any{"type": "text_delta", "contentIndex": 0, "delta": "Hello!"}})
			writeJSON(map[string]any{"type": "message_end", "message": map[string]any{"role": "assistant", "content": []map[string]any{{"type": "text", "text": "Hello!"}}}})
			writeJSON(map[string]any{"type": "agent_end"})
			writeJSON(map[string]any{"type": "response", "id": rid, "command": typ, "success": true, "data": map[string]any{"disposition": "started"}})
		case "extension_ui_response":
		}
	}
	os.Exit(0)
}

func TestPiProviderPromptFollowUpImageFallbackAndExtensionUI(t *testing.T) {
	tmp := t.TempDir()
	logFile := filepath.Join(tmp, "received.jsonl")
	imgDir := filepath.Join(tmp, "imgs")

	testExe, err := os.Executable()
	if err != nil {
		t.Fatalf("resolve test executable: %v", err)
	}
	t.Setenv("PIER_TEST_FAKE_PI_LOG", logFile)

	prov := NewProvider(Config{
		Command:      testExe,
		ExtraArgs:    []string{"-test.run=^TestHelperFakePiProcess$", "--"},
		ImageTempDir: imgDir,
	})

	ctx := context.Background()
	sess, err := prov.StartSession(ctx, provider.StartSessionInput{Cwd: tmp})
	if err != nil {
		t.Fatalf("StartSession failed: %v", err)
	}
	defer sess.Close()

	var mu sync.Mutex
	var gotEvents []protocol.ServerEvent
	unsub := sess.Subscribe(func(ev protocol.ServerEvent) {
		mu.Lock()
		gotEvents = append(gotEvents, ev)
		mu.Unlock()
	})
	defer unsub()

	imgPayload := base64.StdEncoding.EncodeToString([]byte("fake-png-bytes"))
	// 1. Model is text-only: image must be written to disk and appended as [Image available at: ...]
	if err := sess.Prompt(ctx, "inspect this", []protocol.ImageAttachment{{Data: imgPayload, MimeType: "image/png"}}); err != nil {
		t.Fatalf("Prompt with fallback image failed: %v", err)
	}

	// Verify fire-and-forget setWidget/setStatus did NOT overwrite the pending confirm UI.
	pending := sess.State().PendingExtensionUI
	if pending == nil || pending.ID != "ui-1" || pending.Method != "confirm" {
		t.Fatalf("expected PendingExtensionUI to stay ui-1/confirm, got %+v", pending)
	}

	// Respond to extension UI confirm
	yes := true
	if err := sess.RespondExtensionUI(ctx, protocol.ExtensionUIResponse{ID: "ui-1", Confirmed: &yes}); err != nil {
		t.Fatalf("RespondExtensionUI failed: %v", err)
	}

	// 2. Switch to vision model: image should be sent inline in images field
	if err := sess.SetModel(ctx, "test", "vision-model"); err != nil {
		t.Fatalf("SetModel failed: %v", err)
	}
	if err := sess.Prompt(ctx, "see inline", []protocol.ImageAttachment{{Data: imgPayload, MimeType: "image/png"}}); err != nil {
		t.Fatalf("Prompt with inline image failed: %v", err)
	}

	time.Sleep(100 * time.Millisecond)

	rawLog, err := os.ReadFile(logFile)
	if err != nil {
		t.Fatal(err)
	}
	var prompts []map[string]any
	var sawExtResp bool
	for _, line := range strings.Split(strings.TrimSpace(string(rawLog)), "\n") {
		var rec map[string]any
		if json.Unmarshal([]byte(line), &rec) == nil {
			if rec["type"] == "prompt" {
				prompts = append(prompts, rec)
			}
			if rec["type"] == "extension_ui_response" && rec["id"] == "ui-1" && rec["confirmed"] == true {
				sawExtResp = true
			}
		}
	}
	if len(prompts) != 2 {
		t.Fatalf("expected 2 prompt commands, got %d", len(prompts))
	}
	if prompts[0]["streamingBehavior"] != "followUp" {
		t.Fatalf("prompt 0 missing followUp: %+v", prompts[0])
	}
	if _, hasImgs := prompts[0]["images"]; hasImgs {
		t.Fatalf("text-only model should not receive inline images")
	}
	msg0, _ := prompts[0]["message"].(string)
	if !strings.Contains(msg0, "[Image available at: "+imgDir) {
		t.Fatalf("expected image fallback path in prompt 0 message, got %q", msg0)
	}

	if imgs, ok := prompts[1]["images"].([]any); !ok || len(imgs) != 1 {
		t.Fatalf("vision model should receive inline image, got %+v", prompts[1])
	}
	if !sawExtResp {
		t.Fatalf("expected extension_ui_response written to stdin")
	}

	mu.Lock()
	defer mu.Unlock()
	var sawDelta, sawExtReq bool
	for _, ev := range gotEvents {
		if ev.Type == "message_delta" && ev.DeltaType == "text_delta" && ev.Delta == "Hello!" {
			sawDelta = true
		}
		if ev.Type == "extension_ui_request" && ev.Request != nil {
			if ev.Request.Method == "setWidget" || ev.Request.Method == "setStatus" {
				t.Fatalf("unexpected fire-and-forget extension_ui_request emitted: %+v", ev.Request)
			}
			if ev.Request.ID == "ui-1" {
				sawExtReq = true
			}
		}
	}
	if !sawDelta || !sawExtReq {
		t.Fatalf("missing expected events: sawDelta=%v sawExtReq=%v", sawDelta, sawExtReq)
	}
}

func TestScanHistoryGroupsAndPagination(t *testing.T) {
	tmp := t.TempDir()
	root := filepath.Join(tmp, "sessions")
	hotDir := filepath.Join(root, "--home-projects-hot--")
	coldDir := filepath.Join(root, "--home-projects-cold--")
	if err := os.MkdirAll(hotDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(coldDir, 0o755); err != nil {
		t.Fatal(err)
	}

	writeSession := func(dir, name, id, cwd, title string, ts time.Time) {
		t.Helper()
		p := filepath.Join(dir, name)
		line1 := fmt.Sprintf(`{"type":"session","version":3,"id":%q,"timestamp":%q,"cwd":%q}`, id, ts.UTC().Format(time.RFC3339), cwd)
		line2 := fmt.Sprintf(`{"type":"message","id":"u1","parentId":null,"timestamp":%q,"message":{"role":"user","content":%q}}`, ts.UTC().Format(time.RFC3339), title)
		if err := os.WriteFile(p, []byte(line1+"\n"+line2+"\n"), 0o644); err != nil {
			t.Fatal(err)
		}
		if err := os.Chtimes(p, ts, ts); err != nil {
			t.Fatal(err)
		}
	}

	base := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	for i := 0; i < 8; i++ {
		writeSession(hotDir, fmt.Sprintf("hot-%02d.jsonl", i), fmt.Sprintf("hot-%d", i), "/home/projects/hot", fmt.Sprintf("Hot %d", i), base.Add(time.Duration(i)*time.Minute))
	}
	// Corrupted file in hotDir should be skipped when scanned and not break totals for scanned items.
	_ = os.WriteFile(filepath.Join(hotDir, "broken.jsonl"), []byte("not-json\n"), 0o644)
	_ = os.Chtimes(filepath.Join(hotDir, "broken.jsonl"), base.Add(20*time.Minute), base.Add(20*time.Minute))

	for i := 0; i < 2; i++ {
		writeSession(coldDir, fmt.Sprintf("cold-%02d.jsonl", i), fmt.Sprintf("cold-%d", i), "/home/projects/cold", fmt.Sprintf("Cold %d", i), base.Add(-time.Duration(10-i)*time.Hour))
	}

	cfg := ScannerConfig{SessionDir: root}
	groups, err := ScanHistoryGroups(5, cfg)
	if err != nil {
		t.Fatalf("ScanHistoryGroups failed: %v", err)
	}
	if len(groups) != 2 {
		t.Fatalf("expected 2 project groups, got %d: %+v", len(groups), groups)
	}
	if groups[0].Cwd != "/home/projects/hot" || len(groups[0].Sessions) != 5 || groups[0].TotalCount != 8 || !groups[0].HasMore {
		t.Fatalf("unexpected hot group: cwd=%q len=%d total=%d hasMore=%v", groups[0].Cwd, len(groups[0].Sessions), groups[0].TotalCount, groups[0].HasMore)
	}
	if groups[1].Cwd != "/home/projects/cold" || len(groups[1].Sessions) != 2 || groups[1].TotalCount != 2 || groups[1].HasMore {
		t.Fatalf("unexpected cold group: cwd=%q len=%d total=%d hasMore=%v", groups[1].Cwd, len(groups[1].Sessions), groups[1].TotalCount, groups[1].HasMore)
	}

	// Paginate remaining sessions for hot project starting at offset 5.
	page, err := ScanHistorySessionsPage("/home/projects/hot", 5, 10, cfg)
	if err != nil {
		t.Fatalf("ScanHistorySessionsPage failed: %v", err)
	}
	if len(page.Sessions) != 3 || page.Total != 8 || page.HasMore {
		t.Fatalf("unexpected hot page 2: len=%d total=%d hasMore=%v", len(page.Sessions), page.Total, page.HasMore)
	}
	if page.Sessions[0].ID != "hot-2" || page.Sessions[2].ID != "hot-0" {
		t.Fatalf("unexpected order on page 2: %+v", page.Sessions)
	}

	// Full-disk keyword search finds older sessions beyond the per-project 5-item cap.
	found, err := SearchHistorySessions(context.Background(), "", "hot 0", 10, cfg)
	if err != nil {
		t.Fatalf("SearchHistorySessions failed: %v", err)
	}
	if len(found) != 1 || found[0].ID != "hot-0" {
		t.Fatalf("expected to find oldest hot-0 session via search, got %+v", found)
	}

	foundCold, err := SearchHistorySessions(context.Background(), "", "cold", 10, cfg)
	if err != nil {
		t.Fatalf("SearchHistorySessions cold failed: %v", err)
	}
	if len(foundCold) != 2 {
		t.Fatalf("expected 2 cold sessions, got %d", len(foundCold))
	}

	// Respects context cancellation.
	canceledCtx, cancel := context.WithCancel(context.Background())
	cancel()
	if _, err := SearchHistorySessions(canceledCtx, "", "hot", 10, cfg); err == nil {
		t.Fatalf("expected error on canceled context")
	}
}
