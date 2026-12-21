package server

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"pier/internal/manager"
	"pier/internal/protocol"
	"pier/internal/provider"
)

type stubProvider struct{}

func (stubProvider) Name() string { return "pi" }
func (stubProvider) ListHistory(_ context.Context, _ provider.ListHistoryOptions) ([]protocol.HistorySessionSummary, error) {
	return []protocol.HistorySessionSummary{
		{ID: "h1", Provider: "pi", SessionFile: "/tmp/h1.jsonl", Cwd: "/work", Title: "Demo", LastActivityAt: "2026-12-18T00:00:00Z"},
	}, nil
}
func (stubProvider) StartSession(_ context.Context, in provider.StartSessionInput) (provider.RuntimeSession, error) {
	return &stubSession{
		id:   "live-1",
		cwd:  in.Cwd,
		subs: map[uint64]func(protocol.ServerEvent){},
		state: protocol.ActiveSessionState{
			SessionID:     "live-1",
			Provider:      "pi",
			Cwd:           in.Cwd,
			ThinkingLevel: "medium",
		},
	}, nil
}

type stubSession struct {
	id     string
	cwd    string
	mu     sync.Mutex
	state  protocol.ActiveSessionState
	subSeq uint64
	subs   map[uint64]func(protocol.ServerEvent)
}

func (s *stubSession) SessionID() string    { return s.id }
func (s *stubSession) ProviderName() string { return "pi" }
func (s *stubSession) Cwd() string          { return s.cwd }
func (s *stubSession) State() protocol.ActiveSessionState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state
}
func (s *stubSession) GetHistory(_ context.Context) ([]protocol.ChatMessage, error) {
	return []protocol.ChatMessage{}, nil
}
func (s *stubSession) RefreshState(_ context.Context) (protocol.ActiveSessionState, error) {
	return s.State(), nil
}
func (s *stubSession) Prompt(_ context.Context, msg string, _ []protocol.ImageAttachment) error {
	s.emit(protocol.ServerEvent{Type: "agent_start", SessionID: s.id})
	s.emit(protocol.ServerEvent{Type: "message_delta", SessionID: s.id, DeltaType: "text_delta", ContentIndex: 0, Delta: "Echo: " + msg})
	s.emit(protocol.ServerEvent{
		Type:      "message_end",
		SessionID: s.id,
		Message:   &protocol.ChatMessage{Role: "assistant", Content: []protocol.ContentPart{{Type: "text", Text: "Echo: " + msg}}},
	})
	s.emit(protocol.ServerEvent{Type: "agent_end", SessionID: s.id})
	return nil
}
func (s *stubSession) Steer(_ context.Context, _ string, _ []protocol.ImageAttachment) error { return nil }
func (s *stubSession) Abort(_ context.Context) error                                         { return nil }
func (s *stubSession) Compact(_ context.Context, _ string) error                             { return nil }
func (s *stubSession) SetModel(_ context.Context, _, _ string) error                         { return nil }
func (s *stubSession) SetThinkingLevel(_ context.Context, lvl string) error {
	s.mu.Lock()
	s.state.ThinkingLevel = lvl
	s.mu.Unlock()
	return nil
}
func (s *stubSession) RespondExtensionUI(_ context.Context, _ protocol.ExtensionUIResponse) error {
	return nil
}
func (s *stubSession) Subscribe(fn func(protocol.ServerEvent)) func() {
	s.mu.Lock()
	s.subSeq++
	id := s.subSeq
	s.subs[id] = fn
	s.mu.Unlock()
	return func() {
		s.mu.Lock()
		delete(s.subs, id)
		s.mu.Unlock()
	}
}
func (s *stubSession) Close() error { return nil }
func (s *stubSession) emit(ev protocol.ServerEvent) {
	s.mu.Lock()
	fns := make([]func(protocol.ServerEvent), 0, len(s.subs))
	for _, fn := range s.subs {
		fns = append(fns, fn)
	}
	s.mu.Unlock()
	for _, fn := range fns {
		fn(ev)
	}
}

func TestServerAuthOriginAndWSFlow(t *testing.T) {
	tmp := t.TempDir()
	tokPath := filepath.Join(tmp, "token")
	tok, err := LoadOrCreateToken(tokPath)
	if err != nil {
		t.Fatal(err)
	}
	st, err := os.Stat(tokPath)
	if err != nil {
		t.Fatalf("stat token file failed: %v", err)
	}
	if runtime.GOOS != "windows" && st.Mode().Perm() != 0o600 {
		t.Fatalf("token file mode expected 0600, got %v", st.Mode().Perm())
	}

	mgr := manager.New(manager.Config{}, stubProvider{})
	defer mgr.Shutdown()

	prefsPath := filepath.Join(tmp, "preferences.json")
	srv, err := New(Config{Token: tok, Distro: "Ubuntu-24.04", PreferencesPath: prefsPath}, mgr)
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(srv)
	defer ts.Close()

	// 1. /health requires no auth
	resp, err := http.Get(ts.URL + "/health")
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("/health expected 200, got %v (err=%v)", resp, err)
	}
	resp.Body.Close()

	// 2. /api/sessions/history without token -> 401
	resp, err = http.Get(ts.URL + "/api/sessions/history")
	if err != nil || resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected 401 without token, got %d (err=%v)", resp.StatusCode, err)
	}
	resp.Body.Close()

	// 3. Cross-origin request -> 403
	req, _ := http.NewRequest("GET", ts.URL+"/api/bootstrap", nil)
	req.Header.Set("Origin", "https://evil.example")
	resp, err = http.DefaultClient.Do(req)
	if err != nil || resp.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for cross-origin, got %d (err=%v)", resp.StatusCode, err)
	}
	resp.Body.Close()

	// 4. Index HTML injects pier-token meta tag
	resp, err = http.Get(ts.URL + "/")
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("GET / failed: %v", err)
	}
	htmlBytes, _ := io.ReadAll(resp.Body)
	resp.Body.Close()
	if !strings.Contains(string(htmlBytes), `<meta name="pier-token" content="`+tok+`">`) {
		t.Fatalf("expected injected pier-token meta in index.html, got: %s", string(htmlBytes))
	}

	// 4b. Missing static asset under /assets/ must return 404 (never HTML fallback).
	resp, err = http.Get(ts.URL + "/assets/does-not-exist.js")
	if err != nil || resp.StatusCode != http.StatusNotFound {
		t.Fatalf("expected 404 for missing /assets/ file, got %d (err=%v)", resp.StatusCode, err)
	}
	resp.Body.Close()

	// 5. Open session via REST with bearer token
	openBody, _ := json.Marshal(map[string]string{"cwd": tmp})
	openReq, _ := http.NewRequest("POST", ts.URL+"/api/sessions/open", bytes.NewReader(openBody))
	openReq.Header.Set("Authorization", "Bearer "+tok)
	openReq.Header.Set("Content-Type", "application/json")
	resp, err = http.DefaultClient.Do(openReq)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("open session failed: status=%d err=%v", resp.StatusCode, err)
	}
	var openSnap protocol.SessionSnapshotResponse
	_ = json.NewDecoder(resp.Body).Decode(&openSnap)
	resp.Body.Close()
	if openSnap.State.SessionID != "live-1" {
		t.Fatalf("unexpected sessionId: %+v", openSnap)
	}

	// 6. WS without token -> 401
	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws"
	if _, wsResp, err := websocket.DefaultDialer.Dial(wsURL, nil); err == nil || wsResp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expected WS 401 without token, got err=%v resp=%v", err, wsResp)
	}

	// 7. WS with valid token: subscribe -> prompt -> receive delta + message_end + ack
	conn, _, err := websocket.DefaultDialer.Dial(wsURL+"?token="+tok, nil)
	if err != nil {
		t.Fatalf("ws dial failed: %v", err)
	}
	defer conn.Close()

	_ = conn.WriteJSON(protocol.ClientFrame{Type: "subscribe", ReqID: "r1", SessionID: "live-1"})
	_ = conn.WriteJSON(protocol.ClientFrame{Type: "prompt", ReqID: "r2", SessionID: "live-1", Message: "hi"})

	var sawSnapshot, sawDelta, sawPromptAck bool
	_ = conn.SetReadDeadline(time.Now().Add(3 * time.Second))
	for !(sawSnapshot && sawDelta && sawPromptAck) {
		var ev protocol.ServerEvent
		if err := conn.ReadJSON(&ev); err != nil {
			t.Fatalf("ws read error before receiving all expected events: %v", err)
		}
		if ev.Type == "session_snapshot" {
			sawSnapshot = true
		}
		if ev.Type == "message_delta" && ev.Delta == "Echo: hi" {
			sawDelta = true
		}
		if ev.Type == "ack" && ev.ReqID == "r2" && ev.OK != nil && *ev.OK {
			sawPromptAck = true
		}
	}

	// Verify failed command WITHOUT reqId still emits error ack so clients never silently drop failures.
	_ = conn.WriteJSON(protocol.ClientFrame{Type: "prompt", SessionID: "missing-session", Message: "lost?"})
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var sawErrAck bool
	for !sawErrAck {
		var ev protocol.ServerEvent
		if err := conn.ReadJSON(&ev); err != nil {
			t.Fatalf("expected error ack for missing session, got read err: %v", err)
		}
		if ev.Type == "ack" && ev.SessionID == "missing-session" && ev.OK != nil && !*ev.OK && strings.Contains(ev.Error, "not found") {
			sawErrAck = true
		}
	}

	// Disconnect and verify session persists in memory with accumulated message
	conn.Close()
	time.Sleep(50 * time.Millisecond)
	snapAfter, err := mgr.GetSession("live-1")
	if err != nil || len(snapAfter.Messages) != 1 {
		t.Fatalf("expected persisted session with 1 message after WS disconnect, got %+v err=%v", snapAfter, err)
	}

	// 8. Preferences persistence (PUT -> disk -> GET /api/bootstrap)
	putReq, _ := http.NewRequest("PUT", ts.URL+"/api/preferences", bytes.NewBufferString(`{"theme":"dark","sidebarWidth":280,"collapsedProjects":["local::/work"]}`))
	putReq.Header.Set("Authorization", "Bearer "+tok)
	putReq.Header.Set("Content-Type", "application/json")
	resp, err = http.DefaultClient.Do(putReq)
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("PUT /api/preferences failed: status=%v err=%v", resp, err)
	}
	resp.Body.Close()

	resp, err = http.Get(ts.URL + "/api/bootstrap")
	if err != nil || resp.StatusCode != 200 {
		t.Fatalf("GET /api/bootstrap after prefs failed: %v", err)
	}
	var boot protocol.BootstrapResponse
	_ = json.NewDecoder(resp.Body).Decode(&boot)
	resp.Body.Close()
	if boot.Preferences == nil || boot.Preferences.Theme != "dark" || boot.Preferences.SidebarWidth != 280 || len(boot.Preferences.CollapsedProjects) != 1 || boot.Preferences.CollapsedProjects[0] != "local::/work" {
		t.Fatalf("unexpected persisted preferences in bootstrap: %+v", boot.Preferences)
	}
}
