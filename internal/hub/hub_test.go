package hub

import (
	"context"
	"testing"

	"pier/internal/manager"
	"pier/internal/protocol"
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
