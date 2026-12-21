package hub

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"pier/internal/manager"
	"pier/internal/protocol"
	"pier/internal/provider"
)

func TestResolveTargetAndWSLPaths(t *testing.T) {
	cases := []struct {
		envIn, pathIn     string
		wantEnv, wantPath string
	}{
		{"local", `\\wsl.localhost\Ubuntu-24.04\home\projects\pier`, "wsl:Ubuntu-24.04", "/home/projects/pier"},
		{"", `\\wsl$\Debian\var\log`, "wsl:Debian", "/var/log"},
		{"local", `//wsl.localhost/Ubuntu-24.04/home/user`, "wsl:Ubuntu-24.04", "/home/user"},
		{"wsl:Ubuntu-24.04", `D:\CodeSpace\app`, "wsl:Ubuntu-24.04", "/mnt/d/CodeSpace/app"},
		{"wsl:Ubuntu-24.04", `C:\`, "wsl:Ubuntu-24.04", "/mnt/c"},
		{"", `D:\CodeSpace\app`, "local", `D:\CodeSpace\app`},
		{"local", `/home/projects/pier`, "local", "/home/projects/pier"},
	}

	for _, tc := range cases {
		gotEnv, gotPath := ResolveTarget(tc.envIn, tc.pathIn)
		if gotEnv != tc.wantEnv || gotPath != tc.wantPath {
			t.Errorf("ResolveTarget(%q, %q) = (%q, %q), want (%q, %q)",
				tc.envIn, tc.pathIn, gotEnv, gotPath, tc.wantEnv, tc.wantPath)
		}
	}
}

func TestParseWSLListOutputUTF16AndUTF8(t *testing.T) {
	// UTF-16LE with BOM ("Ubuntu-24.04\r\ndocker-desktop\r\nDebian\r\n")
	rawStr := "Ubuntu-24.04\r\ndocker-desktop\r\nDebian\r\n"
	utf16le := []byte{0xFF, 0xFE}
	for _, r := range rawStr {
		utf16le = append(utf16le, byte(r), byte(r>>8))
	}
	got := parseWSLListOutput(utf16le)
	if len(got) != 2 || got[0] != "Ubuntu-24.04" || got[1] != "Debian" {
		t.Fatalf("unexpected UTF-16LE distros: %+v", got)
	}

	gotUTF8 := parseWSLListOutput([]byte("Ubuntu-24.04\n\ndocker-desktop-data\n"))
	if len(gotUTF8) != 1 || gotUTF8[0] != "Ubuntu-24.04" {
		t.Fatalf("unexpected UTF-8 distros: %+v", gotUTF8)
	}
}

type fakeRemote struct {
	env     protocol.EnvironmentInfo
	opened  []protocol.OpenSessionRequest
	history []protocol.HistorySessionSummary
	sent    []protocol.ClientFrame
}

func (f *fakeRemote) Env() protocol.EnvironmentInfo            { return f.env }
func (f *fakeRemote) IsRunning() bool                          { return true }
func (f *fakeRemote) EnsureReady(_ context.Context) error      { return nil }
func (f *fakeRemote) Close()                                   {}
func (f *fakeRemote) ListActive(_ context.Context) ([]protocol.ActiveSessionState, error) {
	return nil, nil
}
func (f *fakeRemote) ListHistory(_ context.Context, _ string, _ int) ([]protocol.HistorySessionSummary, error) {
	return f.history, nil
}
func (f *fakeRemote) ListHistoryPage(_ context.Context, _ string, offset, limit int) (protocol.HistoryListResponse, error) {
	total := len(f.history)
	if offset >= total {
		return protocol.HistoryListResponse{Sessions: []protocol.HistorySessionSummary{}, Total: total}, nil
	}
	items := f.history[offset:]
	if limit > 0 && len(items) > limit {
		items = items[:limit]
	}
	return protocol.HistoryListResponse{
		Sessions: items,
		Total:    total,
		HasMore:  offset+len(items) < total,
	}, nil
}
func (f *fakeRemote) ListHistoryGroups(_ context.Context, perProjectLimit int) ([]protocol.HistoryProjectGroup, error) {
	byCwd := make(map[string]*protocol.HistoryProjectGroup)
	for _, item := range f.history {
		g, ok := byCwd[item.Cwd]
		if !ok {
			g = &protocol.HistoryProjectGroup{
				EnvID:    f.env.ID,
				EnvLabel: f.env.Label,
				Cwd:      item.Cwd,
			}
			byCwd[item.Cwd] = g
		}
		g.Sessions = append(g.Sessions, item)
		g.TotalCount++
	}
	out := make([]protocol.HistoryProjectGroup, 0, len(byCwd))
	for _, g := range byCwd {
		if perProjectLimit > 0 && len(g.Sessions) > perProjectLimit {
			g.Sessions = g.Sessions[:perProjectLimit]
		}
		g.HasMore = g.TotalCount > len(g.Sessions)
		if len(g.Sessions) > 0 {
			g.LastActivityAt = g.Sessions[0].LastActivityAt
		}
		out = append(out, *g)
	}
	return out, nil
}
func (f *fakeRemote) SearchHistory(_ context.Context, _, _ string, _ int) ([]protocol.HistorySessionSummary, error) {
	return f.history, nil
}
func (f *fakeRemote) OpenSession(_ context.Context, req protocol.OpenSessionRequest) (protocol.SessionSnapshotResponse, error) {
	f.opened = append(f.opened, req)
	return protocol.SessionSnapshotResponse{
		State: protocol.ActiveSessionState{
			SessionID: EncodeScopedSessionID(f.env.ID, "r-1"),
			EnvID:     f.env.ID,
			EnvLabel:  f.env.Label,
			Provider:  "pi",
			Cwd:       req.Cwd,
		},
	}, nil
}
func (f *fakeRemote) GetSession(_ context.Context, remoteID string) (protocol.SessionSnapshotResponse, error) {
	return protocol.SessionSnapshotResponse{
		State: protocol.ActiveSessionState{SessionID: EncodeScopedSessionID(f.env.ID, remoteID), EnvID: f.env.ID},
	}, nil
}
func (f *fakeRemote) GetSessionMessages(_ context.Context, _ string, _, _, _ int) (protocol.SessionMessagesResponse, error) {
	return protocol.SessionMessagesResponse{Messages: []protocol.ChatMessage{}}, nil
}
func (f *fakeRemote) CloseSession(_ context.Context, _ string) error { return nil }
func (f *fakeRemote) ListDirs(_ context.Context, path string) (protocol.ListDirsResponse, error) {
	return protocol.ListDirsResponse{Path: path}, nil
}
func (f *fakeRemote) SearchFiles(_ context.Context, _, _ string, _ int) ([]string, error) {
	return []string{"README.md"}, nil
}
func (f *fakeRemote) Subscribe(_ context.Context, remoteID string, _ func(protocol.ServerEvent)) (protocol.SessionSnapshotResponse, func(), error) {
	return protocol.SessionSnapshotResponse{
		State: protocol.ActiveSessionState{SessionID: EncodeScopedSessionID(f.env.ID, remoteID), EnvID: f.env.ID},
	}, func() {}, nil
}
func (f *fakeRemote) SendCommand(_ context.Context, frame protocol.ClientFrame) error {
	f.sent = append(f.sent, frame)
	return nil
}

func TestHubRoutingAndUNCAutoSwitch(t *testing.T) {
	localMgr := manager.New(manager.Config{})
	defer localMgr.Shutdown()

	rem := &fakeRemote{
		env: protocol.EnvironmentInfo{
			ID:        "wsl:Ubuntu-24.04",
			Kind:      "wsl",
			Label:     "WSL · Ubuntu-24.04",
			Distro:    "Ubuntu-24.04",
			Available: true,
			Running:   true,
		},
		history: []protocol.HistorySessionSummary{
			{ID: "h-wsl", EnvID: "wsl:Ubuntu-24.04", EnvLabel: "WSL · Ubuntu-24.04", Cwd: "/home/projects/pier", Title: "WSL task", LastActivityAt: "2026-12-18T10:00:00Z"},
		},
	}
	h := New(localMgr, rem)
	defer h.Shutdown()

	if len(h.Environments()) != 2 {
		t.Fatalf("expected 2 environments, got %+v", h.Environments())
	}

	ctx := context.Background()
	hist, err := h.ListHistory(ctx, "", "", 50)
	if err != nil || len(hist) != 1 || hist[0].EnvID != "wsl:Ubuntu-24.04" {
		t.Fatalf("expected aggregated remote history, got %+v err=%v", hist, err)
	}

	// Passing a Windows UNC WSL path while envId="local" must auto-route to wsl:Ubuntu-24.04 with Linux path.
	snap, err := h.OpenSession(ctx, protocol.OpenSessionRequest{
		EnvID: "local",
		Cwd:   `\\wsl.localhost\Ubuntu-24.04\home\projects\pier`,
	})
	if err != nil {
		t.Fatalf("OpenSession UNC failed: %v", err)
	}
	if snap.State.SessionID != "wsl:Ubuntu-24.04::r-1" || snap.State.Cwd != "/home/projects/pier" {
		t.Fatalf("unexpected UNC routed snapshot: %+v", snap.State)
	}

	// Sending prompt with scoped sessionId must strip prefix before forwarding to remote backend.
	if err := h.Prompt(ctx, snap.State.SessionID, "hello wsl", nil); err != nil {
		t.Fatalf("Prompt routed failed: %v", err)
	}
	if len(rem.sent) != 1 || rem.sent[0].SessionID != "r-1" || rem.sent[0].Message != "hello wsl" {
		t.Fatalf("unexpected forwarded frame: %+v", rem.sent)
	}
}

func TestWSLBackendBuildHashUpgradeAndNonBlockingRead(t *testing.T) {
	var currentHash atomic.Value
	currentHash.Store("stale-hash")

	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/health":
			_ = json.NewEncoder(w).Encode(protocol.HealthResponse{
				OK:        true,
				Version:   "0.2.0",
				BuildHash: currentHash.Load().(string),
				Distro:    "Ubuntu-24.04",
			})
		case "/api/bootstrap":
			_ = json.NewEncoder(w).Encode(protocol.BootstrapResponse{
				Token:   "new-bridge-token",
				HomeDir: "/home/dev",
			})
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer ts.Close()

	b := NewWSLBackend(WSLBackendConfig{
		Distro:     "Ubuntu-24.04",
		PierdGZ:    []byte("fake-gzip-bytes"),
		VersionTag: "fresh-hash",
	})
	b.baseURL = ts.URL

	deployStarted := make(chan struct{})
	allowDeployFinish := make(chan struct{})
	var deployCount atomic.Int32
	b.deployFunc = func(_ context.Context) error {
		deployCount.Add(1)
		close(deployStarted)
		<-allowDeployFinish
		currentHash.Store("fresh-hash")
		return nil
	}

	errCh := make(chan error, 1)
	go func() {
		errCh <- b.EnsureReady(context.Background())
	}()

	// Wait until stale hash triggers deployFunc.
	select {
	case <-deployStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("expected stale buildHash to trigger deployFunc")
	}

	// While deployFunc is blocked, Env() and IsRunning() must return immediately without waiting for startMu.
	start := time.Now()
	env := b.Env()
	running := b.IsRunning()
	if elapsed := time.Since(start); elapsed > 100*time.Millisecond {
		t.Fatalf("Env()/IsRunning() blocked during EnsureReady (%v)", elapsed)
	}
	if env.ID != "wsl:Ubuntu-24.04" || running {
		t.Fatalf("unexpected mid-deploy state: env=%+v running=%v", env, running)
	}

	close(allowDeployFinish)
	if err := <-errCh; err != nil {
		t.Fatalf("EnsureReady failed after upgrade: %v", err)
	}
	if deployCount.Load() != 1 || !b.IsRunning() || b.Env().HomeDir != "/home/dev" {
		t.Fatalf("unexpected post-upgrade state: deploys=%d running=%v env=%+v", deployCount.Load(), b.IsRunning(), b.Env())
	}
}

type raceProvider struct {
	sess *raceSession
}

func (p *raceProvider) Name() string { return "pi" }
func (p *raceProvider) ListHistory(_ context.Context, _ provider.ListHistoryOptions) ([]protocol.HistorySessionSummary, error) {
	return nil, nil
}
func (p *raceProvider) StartSession(_ context.Context, in provider.StartSessionInput) (provider.RuntimeSession, error) {
	p.sess = &raceSession{
		id:   "local-race-1",
		cwd:  in.Cwd,
		subs: make(map[uint64]func(protocol.ServerEvent)),
	}
	return p.sess, nil
}

type raceSession struct {
	id     string
	cwd    string
	mu     sync.Mutex
	subSeq uint64
	subs   map[uint64]func(protocol.ServerEvent)
}

func (s *raceSession) SessionID() string    { return s.id }
func (s *raceSession) ProviderName() string { return "pi" }
func (s *raceSession) Cwd() string          { return s.cwd }
func (s *raceSession) State() protocol.ActiveSessionState {
	return protocol.ActiveSessionState{SessionID: s.id, Provider: "pi", Cwd: s.cwd}
}
func (s *raceSession) GetHistory(_ context.Context) ([]protocol.ChatMessage, error) { return nil, nil }
func (s *raceSession) RefreshState(_ context.Context) (protocol.ActiveSessionState, error) {
	return s.State(), nil
}
func (s *raceSession) Prompt(_ context.Context, _ string, _ []protocol.ImageAttachment) error { return nil }
func (s *raceSession) Steer(_ context.Context, _ string, _ []protocol.ImageAttachment) error  { return nil }
func (s *raceSession) Abort(_ context.Context) error                                          { return nil }
func (s *raceSession) Compact(_ context.Context, _ string) error                              { return nil }
func (s *raceSession) SetModel(_ context.Context, _, _ string) error                          { return nil }
func (s *raceSession) SetThinkingLevel(_ context.Context, _ string) error                     { return nil }
func (s *raceSession) RespondExtensionUI(_ context.Context, _ protocol.ExtensionUIResponse) error {
	return nil
}
func (s *raceSession) Close() error { return nil }
func (s *raceSession) Subscribe(fn func(protocol.ServerEvent)) func() {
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
func (s *raceSession) emitSharedState() {
	st := protocol.ActiveSessionState{SessionID: s.id, Provider: "pi", Cwd: s.cwd, IsStreaming: true}
	ev := protocol.ServerEvent{Type: "state_changed", SessionID: s.id, State: &st}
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

func TestHubSubscribeConcurrentNoRace(t *testing.T) {
	rp := &raceProvider{}
	localMgr := manager.New(manager.Config{}, rp)
	defer localMgr.Shutdown()

	h := New(localMgr)
	defer h.Shutdown()

	ctx := context.Background()
	snap, err := h.OpenSession(ctx, protocol.OpenSessionRequest{Cwd: "/work"})
	if err != nil {
		t.Fatal(err)
	}

	var wg sync.WaitGroup
	makeReader := func() func(protocol.ServerEvent) {
		ch := make(chan protocol.ServerEvent, 64)
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 40; i++ {
				ev := <-ch
				_, _ = json.Marshal(ev)
			}
		}()
		return func(ev protocol.ServerEvent) {
			ch <- ev
		}
	}

	_, unsub1, err := h.Subscribe(ctx, snap.State.SessionID, makeReader())
	if err != nil {
		t.Fatal(err)
	}
	defer unsub1()
	_, unsub2, err := h.Subscribe(ctx, snap.State.SessionID, makeReader())
	if err != nil {
		t.Fatal(err)
	}
	defer unsub2()

	for i := 0; i < 40; i++ {
		rp.sess.emitSharedState()
	}
	wg.Wait()
}
