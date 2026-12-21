package hub

import (
	"context"
	"errors"
	"fmt"
	"os"
	"runtime"
	"sort"
	"strings"
	"sync"

	"pier/internal/manager"
	"pier/internal/protocol"
)

// ErrEnvironmentNotFound is returned when an unknown envId is requested.
var ErrEnvironmentNotFound = errors.New("environment not found")

// Hub unifies the local Manager and zero or more RemoteBackends (e.g. embedded WSL distros)
// behind one seamless API for the HTTP/WS server.
type Hub struct {
	local        *manager.Manager
	localEnv     protocol.EnvironmentInfo
	defaultEnvID string

	mu      sync.RWMutex
	remotes map[string]RemoteBackend // envID -> backend
	order   []string                 // deterministic display order of remote envIDs
}

// New creates a Hub backed by a local Manager and optional remote backends.
func New(local *manager.Manager, remotes ...RemoteBackend) *Hub {
	home, _ := os.UserHomeDir()
	localKind := "linux"
	localLabel := "Linux 本机"
	if runtime.GOOS == "windows" {
		localKind = "windows"
		localLabel = "Windows 本机"
	} else if d := strings.TrimSpace(os.Getenv("WSL_DISTRO_NAME")); d != "" {
		localKind = "wsl"
		localLabel = "WSL · " + d
	}

	h := &Hub{
		local: local,
		localEnv: protocol.EnvironmentInfo{
			ID:        LocalEnvID,
			Kind:      localKind,
			Label:     localLabel,
			Distro:    strings.TrimSpace(os.Getenv("WSL_DISTRO_NAME")),
			HomeDir:   home,
			Available: true,
			Running:   true,
		},
		defaultEnvID: LocalEnvID,
		remotes:      make(map[string]RemoteBackend, len(remotes)),
	}
	for _, rb := range remotes {
		if rb == nil {
			continue
		}
		env := rb.Env()
		h.remotes[env.ID] = rb
		h.order = append(h.order, env.ID)
	}
	// On Windows, if WSL distros exist, default to the first WSL distro when local pi is absent,
	// while still keeping Windows 本机 available right next to it.
	if runtime.GOOS == "windows" && len(h.order) > 0 {
		h.defaultEnvID = h.order[0]
	}
	return h
}

// DefaultEnvID returns the preferred default environment ID for the UI.
func (h *Hub) DefaultEnvID() string {
	return h.defaultEnvID
}

// Environments returns all available environments (local + discovered WSL distros).
func (h *Hub) Environments() []protocol.EnvironmentInfo {
	h.mu.RLock()
	defer h.mu.RUnlock()
	out := make([]protocol.EnvironmentInfo, 0, 1+len(h.order))
	out = append(out, h.localEnv)
	for _, id := range h.order {
		if rb, ok := h.remotes[id]; ok {
			out = append(out, rb.Env())
		}
	}
	return out
}

// WarmupDefaultRemote asynchronously warms up the first WSL backend (if any) so initial history loads quickly.
func (h *Hub) WarmupDefaultRemote(ctx context.Context) {
	h.mu.RLock()
	var first RemoteBackend
	if len(h.order) > 0 {
		first = h.remotes[h.order[0]]
	}
	h.mu.RUnlock()
	if first != nil {
		go func() {
			_ = first.EnsureReady(ctx)
		}()
	}
}

func (h *Hub) remote(envID string) (RemoteBackend, bool) {
	h.mu.RLock()
	defer h.mu.RUnlock()
	rb, ok := h.remotes[envID]
	return rb, ok
}

// ListHistory aggregates history from local and remote environments (or filters to one envId).
func (h *Hub) ListHistory(ctx context.Context, envID, cwd string, limit int) ([]protocol.HistorySessionSummary, error) {
	page, err := h.ListHistoryPage(ctx, envID, cwd, 0, limit)
	if err != nil {
		return nil, err
	}
	return page.Sessions, nil
}

// ListHistoryPage aggregates paginated history from local and remote environments.
func (h *Hub) ListHistoryPage(ctx context.Context, envID, cwd string, offset, limit int) (protocol.HistoryListResponse, error) {
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = 100
	}
	if cwd != "" {
		resolvedEnv, resolvedCwd := ResolveTarget(envID, cwd)
		envID = resolvedEnv
		cwd = resolvedCwd
	}

	if envID != "" && envID != LocalEnvID {
		rb, ok := h.remote(envID)
		if !ok {
			return protocol.HistoryListResponse{}, fmt.Errorf("%w: %s", ErrEnvironmentNotFound, envID)
		}
		return rb.ListHistoryPage(ctx, cwd, offset, limit)
	}

	// Single local environment (explicit envId=local or cwd targeting local).
	if envID == LocalEnvID || cwd != "" {
		page, err := h.local.ListHistoryPage(ctx, cwd, offset, limit)
		if err != nil {
			return protocol.HistoryListResponse{}, err
		}
		for i := range page.Sessions {
			page.Sessions[i].EnvID = h.localEnv.ID
			page.Sessions[i].EnvLabel = h.localEnv.Label
		}
		if page.Sessions == nil {
			page.Sessions = []protocol.HistorySessionSummary{}
		}
		return page, nil
	}

	// Unfiltered cross-environment listing: fetch offset+limit from each env and merge.
	fetchLimit := offset + limit
	var all []protocol.HistorySessionSummary
	if localPage, err := h.local.ListHistoryPage(ctx, "", 0, fetchLimit); err == nil {
		for i := range localPage.Sessions {
			localPage.Sessions[i].EnvID = h.localEnv.ID
			localPage.Sessions[i].EnvLabel = h.localEnv.Label
		}
		all = append(all, localPage.Sessions...)
	}

	h.mu.RLock()
	remotes := make([]RemoteBackend, 0, len(h.order))
	for _, id := range h.order {
		if rb, ok := h.remotes[id]; ok {
			remotes = append(remotes, rb)
		}
	}
	h.mu.RUnlock()

	var wg sync.WaitGroup
	var mu sync.Mutex
	for idx, rb := range remotes {
		// Always query already-running backends and the primary (first) WSL distro.
		if !rb.IsRunning() && idx > 0 {
			continue
		}
		wg.Add(1)
		go func(b RemoteBackend) {
			defer wg.Done()
			if page, err := b.ListHistoryPage(ctx, "", 0, fetchLimit); err == nil {
				mu.Lock()
				all = append(all, page.Sessions...)
				mu.Unlock()
			}
		}(rb)
	}
	wg.Wait()

	sort.Slice(all, func(i, j int) bool {
		return all[i].LastActivityAt > all[j].LastActivityAt
	})
	total := len(all)
	if offset >= len(all) {
		return protocol.HistoryListResponse{
			Sessions: []protocol.HistorySessionSummary{},
			Total:    total,
			HasMore:  false,
		}, nil
	}
	all = all[offset:]
	if len(all) > limit {
		all = all[:limit]
	}
	if all == nil {
		all = []protocol.HistorySessionSummary{}
	}
	return protocol.HistoryListResponse{
		Sessions: all,
		Total:    total,
		HasMore:  offset+len(all) < total,
	}, nil
}

// ListHistoryGroups aggregates per-project history groups across local and remote environments.
func (h *Hub) ListHistoryGroups(ctx context.Context, envID string, perProjectLimit int) ([]protocol.HistoryProjectGroup, error) {
	if perProjectLimit <= 0 {
		perProjectLimit = 5
	}
	if envID != "" && envID != LocalEnvID {
		rb, ok := h.remote(envID)
		if !ok {
			return nil, fmt.Errorf("%w: %s", ErrEnvironmentNotFound, envID)
		}
		return rb.ListHistoryGroups(ctx, perProjectLimit)
	}

	var all []protocol.HistoryProjectGroup
	if localGroups, err := h.local.ListHistoryGroups(ctx, perProjectLimit); err == nil {
		for i := range localGroups {
			localGroups[i].EnvID = h.localEnv.ID
			localGroups[i].EnvLabel = h.localEnv.Label
			for j := range localGroups[i].Sessions {
				localGroups[i].Sessions[j].EnvID = h.localEnv.ID
				localGroups[i].Sessions[j].EnvLabel = h.localEnv.Label
			}
		}
		all = append(all, localGroups...)
	}

	if envID == "" {
		h.mu.RLock()
		remotes := make([]RemoteBackend, 0, len(h.order))
		for _, id := range h.order {
			if rb, ok := h.remotes[id]; ok {
				remotes = append(remotes, rb)
			}
		}
		h.mu.RUnlock()

		var wg sync.WaitGroup
		var mu sync.Mutex
		for idx, rb := range remotes {
			if !rb.IsRunning() && idx > 0 {
				continue
			}
			wg.Add(1)
			go func(b RemoteBackend) {
				defer wg.Done()
				if groups, err := b.ListHistoryGroups(ctx, perProjectLimit); err == nil {
					mu.Lock()
					all = append(all, groups...)
					mu.Unlock()
				}
			}(rb)
		}
		wg.Wait()
	}

	sort.Slice(all, func(i, j int) bool {
		return all[i].LastActivityAt > all[j].LastActivityAt
	})
	if all == nil {
		all = []protocol.HistoryProjectGroup{}
	}
	return all, nil
}

// SearchHistory searches persisted sessions across local and remote environments.
func (h *Hub) SearchHistory(ctx context.Context, envID, cwd, query string, limit int) ([]protocol.HistorySessionSummary, error) {
	if strings.TrimSpace(query) == "" {
		return []protocol.HistorySessionSummary{}, nil
	}
	if limit <= 0 {
		limit = 30
	}
	if cwd != "" {
		resolvedEnv, resolvedCwd := ResolveTarget(envID, cwd)
		envID = resolvedEnv
		cwd = resolvedCwd
	}

	if envID != "" && envID != LocalEnvID {
		rb, ok := h.remote(envID)
		if !ok {
			return nil, fmt.Errorf("%w: %s", ErrEnvironmentNotFound, envID)
		}
		return rb.SearchHistory(ctx, cwd, query, limit)
	}

	var all []protocol.HistorySessionSummary
	if localItems, err := h.local.SearchHistory(ctx, cwd, query, limit); err == nil {
		for i := range localItems {
			localItems[i].EnvID = h.localEnv.ID
			localItems[i].EnvLabel = h.localEnv.Label
		}
		all = append(all, localItems...)
	} else if ctx.Err() != nil {
		return nil, ctx.Err()
	}

	if envID == "" {
		h.mu.RLock()
		remotes := make([]RemoteBackend, 0, len(h.order))
		for _, id := range h.order {
			if rb, ok := h.remotes[id]; ok {
				remotes = append(remotes, rb)
			}
		}
		h.mu.RUnlock()

		var wg sync.WaitGroup
		var mu sync.Mutex
		for idx, rb := range remotes {
			if !rb.IsRunning() && idx > 0 {
				continue
			}
			wg.Add(1)
			go func(b RemoteBackend) {
				defer wg.Done()
				if items, err := b.SearchHistory(ctx, "", query, limit); err == nil {
					mu.Lock()
					all = append(all, items...)
					mu.Unlock()
				}
			}(rb)
		}
		wg.Wait()
	}

	sort.Slice(all, func(i, j int) bool {
		return all[i].LastActivityAt > all[j].LastActivityAt
	})
	if len(all) > limit {
		all = all[:limit]
	}
	if all == nil {
		all = []protocol.HistorySessionSummary{}
	}
	return all, nil
}

// ListActive returns active sessions across local and running remote environments.
func (h *Hub) ListActive(ctx context.Context) []protocol.ActiveSessionState {
	localActive := h.local.ListActive()
	for i := range localActive {
		localActive[i].EnvID = h.localEnv.ID
		localActive[i].EnvLabel = h.localEnv.Label
	}
	out := append([]protocol.ActiveSessionState(nil), localActive...)

	h.mu.RLock()
	remotes := make([]RemoteBackend, 0, len(h.order))
	for _, id := range h.order {
		if rb, ok := h.remotes[id]; ok && rb.IsRunning() {
			remotes = append(remotes, rb)
		}
	}
	h.mu.RUnlock()

	for _, rb := range remotes {
		if items, err := rb.ListActive(ctx); err == nil {
			out = append(out, items...)
		}
	}
	return out
}

// OpenSession resolves UNC/drive paths and opens a session on the matching environment.
func (h *Hub) OpenSession(ctx context.Context, req protocol.OpenSessionRequest) (protocol.SessionSnapshotResponse, error) {
	envID, resolvedCwd := ResolveTarget(req.EnvID, req.Cwd)
	req.EnvID = envID
	req.Cwd = resolvedCwd

	if envID == LocalEnvID {
		snap, err := h.local.OpenSession(ctx, req)
		if err != nil {
			return protocol.SessionSnapshotResponse{}, err
		}
		snap.State.EnvID = h.localEnv.ID
		snap.State.EnvLabel = h.localEnv.Label
		return snap, nil
	}

	rb, ok := h.remote(envID)
	if !ok {
		return protocol.SessionSnapshotResponse{}, fmt.Errorf("%w: %s", ErrEnvironmentNotFound, envID)
	}
	return rb.OpenSession(ctx, req)
}

func (h *Hub) GetSession(ctx context.Context, sessionID string) (protocol.SessionSnapshotResponse, error) {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		snap, err := h.local.GetSession(innerID)
		if err != nil {
			return protocol.SessionSnapshotResponse{}, err
		}
		snap.State.EnvID = h.localEnv.ID
		snap.State.EnvLabel = h.localEnv.Label
		return snap, nil
	}
	rb, ok := h.remote(envID)
	if !ok {
		return protocol.SessionSnapshotResponse{}, manager.ErrSessionNotFound
	}
	return rb.GetSession(ctx, innerID)
}

func (h *Hub) GetSessionMessages(ctx context.Context, sessionID string, before, limit, fromIndex int) (protocol.SessionMessagesResponse, error) {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.GetSessionMessages(innerID, before, limit, fromIndex)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return protocol.SessionMessagesResponse{}, manager.ErrSessionNotFound
	}
	return rb.GetSessionMessages(ctx, innerID, before, limit, fromIndex)
}

func (h *Hub) CloseSession(ctx context.Context, sessionID string) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.CloseSession(innerID)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.CloseSession(ctx, innerID)
}

func (h *Hub) ListDirs(ctx context.Context, envID, rawPath string) (protocol.ListDirsResponse, error) {
	resolvedEnv, resolvedPath := ResolveTarget(envID, rawPath)
	if resolvedEnv == LocalEnvID {
		return manager.ListDirs(resolvedPath)
	}
	rb, ok := h.remote(resolvedEnv)
	if !ok {
		return protocol.ListDirsResponse{}, fmt.Errorf("%w: %s", ErrEnvironmentNotFound, resolvedEnv)
	}
	return rb.ListDirs(ctx, resolvedPath)
}

func (h *Hub) SearchFiles(ctx context.Context, envID, cwd, q string, limit int) ([]string, error) {
	resolvedEnv, resolvedCwd := ResolveTarget(envID, cwd)
	if resolvedEnv == LocalEnvID {
		return manager.SearchFiles(resolvedCwd, q, limit)
	}
	rb, ok := h.remote(resolvedEnv)
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrEnvironmentNotFound, resolvedEnv)
	}
	return rb.SearchFiles(ctx, resolvedCwd, q, limit)
}

func (h *Hub) Subscribe(ctx context.Context, sessionID string, fn func(protocol.ServerEvent)) (protocol.SessionSnapshotResponse, func(), error) {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		snap, unsub, err := h.local.Subscribe(innerID, func(ev protocol.ServerEvent) {
			if ev.State != nil {
				// Copy-on-write so concurrent subscribers do not race on the shared ActiveSessionState pointer.
				st := *ev.State
				st.EnvID = h.localEnv.ID
				st.EnvLabel = h.localEnv.Label
				ev.State = &st
			}
			fn(ev)
		})
		if err != nil {
			return protocol.SessionSnapshotResponse{}, nil, err
		}
		snap.State.EnvID = h.localEnv.ID
		snap.State.EnvLabel = h.localEnv.Label
		return snap, unsub, nil
	}
	rb, ok := h.remote(envID)
	if !ok {
		return protocol.SessionSnapshotResponse{}, nil, manager.ErrSessionNotFound
	}
	return rb.Subscribe(ctx, innerID, fn)
}

func (h *Hub) Prompt(ctx context.Context, sessionID, message string, images []protocol.ImageAttachment) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.Prompt(ctx, innerID, message, images)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.SendCommand(ctx, protocol.ClientFrame{
		Type:      "prompt",
		SessionID: innerID,
		Message:   message,
		Images:    images,
	})
}

func (h *Hub) Steer(ctx context.Context, sessionID, message string, images []protocol.ImageAttachment) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.Steer(ctx, innerID, message, images)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.SendCommand(ctx, protocol.ClientFrame{
		Type:      "steer",
		SessionID: innerID,
		Message:   message,
		Images:    images,
	})
}

func (h *Hub) Abort(ctx context.Context, sessionID string) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.Abort(ctx, innerID)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.SendCommand(ctx, protocol.ClientFrame{
		Type:      "abort",
		SessionID: innerID,
	})
}

func (h *Hub) Compact(ctx context.Context, sessionID, customInstructions string) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.Compact(ctx, innerID, customInstructions)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.SendCommand(ctx, protocol.ClientFrame{
		Type:               "compact",
		SessionID:          innerID,
		CustomInstructions: customInstructions,
	})
}

func (h *Hub) SetModel(ctx context.Context, sessionID, providerName, modelID string) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.SetModel(ctx, innerID, providerName, modelID)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.SendCommand(ctx, protocol.ClientFrame{
		Type:      "set_model",
		SessionID: innerID,
		Provider:  providerName,
		ModelID:   modelID,
	})
}

func (h *Hub) SetThinkingLevel(ctx context.Context, sessionID, level string) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.SetThinkingLevel(ctx, innerID, level)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.SendCommand(ctx, protocol.ClientFrame{
		Type:      "set_thinking_level",
		SessionID: innerID,
		Level:     level,
	})
}

func (h *Hub) RespondExtensionUI(ctx context.Context, sessionID string, resp protocol.ExtensionUIResponse) error {
	envID, innerID := DecodeScopedSessionID(sessionID)
	if envID == LocalEnvID {
		return h.local.RespondExtensionUI(ctx, innerID, resp)
	}
	rb, ok := h.remote(envID)
	if !ok {
		return manager.ErrSessionNotFound
	}
	return rb.SendCommand(ctx, protocol.ClientFrame{
		Type:      "extension_ui_response",
		SessionID: innerID,
		ID:        resp.ID,
		Value:     resp.Value,
		Confirmed: resp.Confirmed,
		Cancelled: resp.Cancelled,
	})
}

// Shutdown closes local sessions and remote WS bridges (note: WSL pierd daemons stay alive for session persistence).
func (h *Hub) Shutdown() {
	h.mu.RLock()
	remotes := make([]RemoteBackend, 0, len(h.remotes))
	for _, rb := range h.remotes {
		remotes = append(remotes, rb)
	}
	h.mu.RUnlock()

	for _, rb := range remotes {
		rb.Close()
	}
	h.local.Shutdown()
}
