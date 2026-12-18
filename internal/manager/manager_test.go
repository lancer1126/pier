package manager

import (
	"context"
	"os"
	"path/filepath"
	"sync"
	"testing"
	"time"

	"pier/internal/protocol"
	"pier/internal/provider"
)

type fakeProvider struct {
	mu       sync.Mutex
	sessions []*fakeSession
	history  []protocol.HistorySessionSummary
}

func (f *fakeProvider) Name() string { return "pi" }

func (f *fakeProvider) ListHistory(_ context.Context, _ provider.ListHistoryOptions) ([]protocol.HistorySessionSummary, error) {
	return append([]protocol.HistorySessionSummary(nil), f.history...), nil
}

func (f *fakeProvider) StartSession(_ context.Context, input provider.StartSessionInput) (provider.RuntimeSession, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	id := input.SessionID
	if id == "" {
		id = "sess-" + time.Now().Format("150405.000000")
	}
	fs := &fakeSession{
		id:   id,
		cwd:  input.Cwd,
		subs: map[uint64]func(protocol.ServerEvent){},
		state: protocol.ActiveSessionState{
			SessionID:     id,
			Provider:      "pi",
			Cwd:           input.Cwd,
			SessionFile:   input.SessionFile,
			ThinkingLevel: "medium",
		},
	}
	f.sessions = append(f.sessions, fs)
	return fs, nil
}

type fakeSession struct {
	id     string
	cwd    string
	mu     sync.Mutex
	state  protocol.ActiveSessionState
	closed bool
	subSeq uint64
	subs   map[uint64]func(protocol.ServerEvent)
}

func (s *fakeSession) SessionID() string    { return s.id }
func (s *fakeSession) ProviderName() string { return "pi" }
func (s *fakeSession) Cwd() string          { return s.cwd }
func (s *fakeSession) State() protocol.ActiveSessionState {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.state
}
func (s *fakeSession) GetHistory(_ context.Context) ([]protocol.ChatMessage, error) {
	return []protocol.ChatMessage{}, nil
}
func (s *fakeSession) RefreshState(_ context.Context) (protocol.ActiveSessionState, error) {
	return s.State(), nil
}
func (s *fakeSession) Prompt(_ context.Context, message string, _ []protocol.ImageAttachment) error {
	s.emit(protocol.ServerEvent{
		Type:      "message_end",
		SessionID: s.id,
		Message:   &protocol.ChatMessage{Role: "user", Content: []protocol.ContentPart{{Type: "text", Text: message}}},
	})
	return nil
}
func (s *fakeSession) Steer(_ context.Context, _ string, _ []protocol.ImageAttachment) error { return nil }
func (s *fakeSession) Abort(_ context.Context) error                                         { return nil }
func (s *fakeSession) Compact(_ context.Context, _ string) error                             { return nil }
func (s *fakeSession) SetModel(_ context.Context, _, _ string) error                         { return nil }
func (s *fakeSession) SetThinkingLevel(_ context.Context, level string) error {
	s.mu.Lock()
	s.state.ThinkingLevel = level
	s.mu.Unlock()
	return nil
}
func (s *fakeSession) RespondExtensionUI(_ context.Context, _ protocol.ExtensionUIResponse) error {
	return nil
}
func (s *fakeSession) Subscribe(fn func(protocol.ServerEvent)) func() {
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
func (s *fakeSession) Close() error {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	return nil
}
func (s *fakeSession) emit(ev protocol.ServerEvent) {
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

func TestManagerDeduplicationSnapshotAndIdleReap(t *testing.T) {
	fp := &fakeProvider{}
	mgr := New(Config{IdleTimeout: 120 * time.Millisecond, ReapInterval: 30 * time.Millisecond}, fp)
	defer mgr.Shutdown()

	ctx := context.Background()
	snap1, err := mgr.OpenSession(ctx, protocol.OpenSessionRequest{Cwd: "/work", SessionFile: "/work/a.jsonl"})
	if err != nil {
		t.Fatal(err)
	}
	// Opening same sessionFile must reuse active session.
	snap2, err := mgr.OpenSession(ctx, protocol.OpenSessionRequest{Cwd: "/work", SessionFile: "/work/a.jsonl"})
	if err != nil {
		t.Fatal(err)
	}
	if snap1.State.SessionID != snap2.State.SessionID {
		t.Fatalf("expected deduplicated session id, got %s vs %s", snap1.State.SessionID, snap2.State.SessionID)
	}

	// Subscribe before idle reap to verify process_exit is broadcast on recycle.
	exitCh := make(chan protocol.ServerEvent, 4)
	_, unsub, err := mgr.Subscribe(snap1.State.SessionID, func(ev protocol.ServerEvent) {
		if ev.Type == "process_exit" {
			exitCh <- ev
		}
	})
	if err != nil {
		t.Fatal(err)
	}
	defer unsub()

	// Running session must NOT be reaped even past IdleTimeout.
	fp.sessions[0].mu.Lock()
	fp.sessions[0].state.IsStreaming = true
	fp.sessions[0].mu.Unlock()

	time.Sleep(200 * time.Millisecond)
	if len(mgr.ListActive()) != 1 {
		t.Fatalf("running session was prematurely reaped")
	}

	// Mark idle; it should now be reaped.
	fp.sessions[0].mu.Lock()
	fp.sessions[0].state.IsStreaming = false
	fp.sessions[0].mu.Unlock()

	deadline := time.Now().Add(time.Second)
	for time.Now().Before(deadline) {
		if len(mgr.ListActive()) == 0 {
			break
		}
		time.Sleep(30 * time.Millisecond)
	}
	if len(mgr.ListActive()) != 0 {
		t.Fatalf("idle session was not reaped")
	}
	fp.sessions[0].mu.Lock()
	closed := fp.sessions[0].closed
	fp.sessions[0].mu.Unlock()
	if !closed {
		t.Fatalf("expected reaped session runtime.Close() to be called")
	}
	select {
	case ev := <-exitCh:
		if ev.SessionID != snap1.State.SessionID {
			t.Fatalf("unexpected process_exit sessionId: %+v", ev)
		}
	case <-time.After(500 * time.Millisecond):
		t.Fatalf("expected process_exit broadcast before idle reap")
	}
}

func TestWorkspaceListDirsAndSearchFiles(t *testing.T) {
	tmp := t.TempDir()
	_ = os.MkdirAll(filepath.Join(tmp, "repoA", ".git"), 0o755)
	_ = os.MkdirAll(filepath.Join(tmp, "plainB"), 0o755)
	_ = os.MkdirAll(filepath.Join(tmp, "node_modules", "pkg"), 0o755)
	_ = os.WriteFile(filepath.Join(tmp, "repoA", "decoder.go"), []byte("package a"), 0o644)
	_ = os.WriteFile(filepath.Join(tmp, "node_modules", "pkg", "decoder.go"), []byte("ignore"), 0o644)

	dirs, err := ListDirs(tmp)
	if err != nil {
		t.Fatal(err)
	}
	if len(dirs.Entries) != 3 { // plainB, repoA, node_modules
		t.Fatalf("unexpected dirs count: %+v", dirs.Entries)
	}
	var foundRepoA bool
	for _, e := range dirs.Entries {
		if e.Name == "repoA" && e.IsGit {
			foundRepoA = true
		}
	}
	if !foundRepoA {
		t.Fatalf("expected repoA with isGit=true in %+v", dirs.Entries)
	}

	files, err := SearchFiles(tmp, "dec", 10)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != 1 || files[0] != "repoA/decoder.go" {
		t.Fatalf("expected only repoA/decoder.go (node_modules skipped), got %+v", files)
	}
}
