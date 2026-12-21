package manager

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"pier/internal/protocol"
	"pier/internal/provider"
)

var (
	ErrSessionNotFound  = errors.New("active session not found")
	ErrProviderNotFound = errors.New("provider not found")
)

type managedSession struct {
	sessionID    string
	providerName string
	cwd          string
	sessionFile  string

	readyCh     chan struct{}
	startCancel context.CancelFunc

	mu         sync.RWMutex
	runtime    provider.RuntimeSession
	initState  protocol.ActiveSessionState
	startErr   error
	closed     bool
	unsub      func()
	messages   []protocol.ChatMessage
	lastActive time.Time
	subs       map[uint64]func(protocol.ServerEvent)
	subSeq     uint64
}

// Config configures the session Manager.
type Config struct {
	DefaultProvider string
	IdleTimeout     time.Duration
	ReapInterval    time.Duration
}

// Manager manages active provider sessions, fan-out subscriptions, and idle reaping.
type Manager struct {
	cfg       Config
	providers map[string]provider.Provider

	mu       sync.RWMutex
	sessions map[string]*managedSession
	stopCh   chan struct{}
	stopOnce sync.Once
}

// New creates a session Manager and starts its idle reaper when IdleTimeout > 0.
func New(cfg Config, provs ...provider.Provider) *Manager {
	if cfg.DefaultProvider == "" {
		cfg.DefaultProvider = "pi"
	}
	if cfg.ReapInterval <= 0 {
		if cfg.IdleTimeout > 0 && cfg.IdleTimeout < time.Minute {
			cfg.ReapInterval = cfg.IdleTimeout / 2
			if cfg.ReapInterval < 20*time.Millisecond {
				cfg.ReapInterval = 20 * time.Millisecond
			}
		} else {
			cfg.ReapInterval = 30 * time.Second
		}
	}
	pm := make(map[string]provider.Provider, len(provs))
	for _, p := range provs {
		pm[p.Name()] = p
	}
	m := &Manager{
		cfg:       cfg,
		providers: pm,
		sessions:  make(map[string]*managedSession),
		stopCh:    make(chan struct{}),
	}
	if cfg.IdleTimeout > 0 {
		go m.reapLoop()
	}
	return m
}

func (m *Manager) getProvider(name string) (provider.Provider, error) {
	if strings.TrimSpace(name) == "" {
		name = m.cfg.DefaultProvider
	}
	p, ok := m.providers[name]
	if !ok {
		return nil, fmt.Errorf("%w: %s", ErrProviderNotFound, name)
	}
	return p, nil
}

// ListHistory scans disk history from all registered providers and overlays live active/running flags.
func (m *Manager) ListHistory(ctx context.Context, cwd string, limit int) ([]protocol.HistorySessionSummary, error) {
	page, err := m.ListHistoryPage(ctx, cwd, 0, limit)
	if err != nil {
		return nil, err
	}
	return page.Sessions, nil
}

// ListHistoryPage scans disk history with offset/limit pagination and total count.
func (m *Manager) ListHistoryPage(ctx context.Context, cwd string, offset, limit int) (protocol.HistoryListResponse, error) {
	if offset < 0 {
		offset = 0
	}
	activeByFile := m.activeSessionsByFile()

	// Fast path: single provider implementing GroupedHistoryProvider.
	if len(m.providers) == 1 {
		for _, p := range m.providers {
			if gp, ok := p.(provider.GroupedHistoryProvider); ok {
				page, err := gp.ListHistoryPage(ctx, provider.ListHistoryOptions{
					Cwd:    cwd,
					Offset: offset,
					Limit:  limit,
				})
				if err != nil {
					return protocol.HistoryListResponse{Sessions: []protocol.HistorySessionSummary{}}, nil
				}
				overlayActiveStatus(page.Sessions, activeByFile)
				if page.Sessions == nil {
					page.Sessions = []protocol.HistorySessionSummary{}
				}
				return page, nil
			}
		}
	}

	var all []protocol.HistorySessionSummary
	fetchLimit := limit
	if fetchLimit > 0 && offset > 0 {
		fetchLimit = offset + limit
	}
	for _, p := range m.providers {
		items, err := p.ListHistory(ctx, provider.ListHistoryOptions{Cwd: cwd, Limit: fetchLimit})
		if err != nil {
			continue
		}
		all = append(all, items...)
	}

	overlayActiveStatus(all, activeByFile)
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
	if limit > 0 && len(all) > limit {
		all = all[:limit]
	}
	return protocol.HistoryListResponse{
		Sessions: all,
		Total:    total,
		HasMore:  offset+len(all) < total,
	}, nil
}

// ListHistoryGroups scans disk history grouped by workspace directory with per-project limits.
func (m *Manager) ListHistoryGroups(ctx context.Context, perProjectLimit int) ([]protocol.HistoryProjectGroup, error) {
	if perProjectLimit <= 0 {
		perProjectLimit = 5
	}
	activeByFile := m.activeSessionsByFile()

	byCwd := make(map[string]*protocol.HistoryProjectGroup)
	for _, p := range m.providers {
		var groups []protocol.HistoryProjectGroup
		if gp, ok := p.(provider.GroupedHistoryProvider); ok {
			var err error
			groups, err = gp.ListHistoryGroups(ctx, perProjectLimit)
			if err != nil {
				continue
			}
		} else {
			items, err := p.ListHistory(ctx, provider.ListHistoryOptions{Limit: 100})
			if err != nil {
				continue
			}
			groups = groupSessionsByCwd(items, perProjectLimit)
		}

		for _, g := range groups {
			overlayActiveStatus(g.Sessions, activeByFile)
			existing, ok := byCwd[g.Cwd]
			if !ok {
				cp := g
				cp.Sessions = append([]protocol.HistorySessionSummary(nil), g.Sessions...)
				byCwd[g.Cwd] = &cp
				continue
			}
			existing.Sessions = append(existing.Sessions, g.Sessions...)
			existing.TotalCount += g.TotalCount
		}
	}

	out := make([]protocol.HistoryProjectGroup, 0, len(byCwd))
	for _, g := range byCwd {
		if len(g.Sessions) == 0 {
			continue
		}
		sort.Slice(g.Sessions, func(i, j int) bool {
			return g.Sessions[i].LastActivityAt > g.Sessions[j].LastActivityAt
		})
		if len(g.Sessions) > perProjectLimit {
			g.Sessions = g.Sessions[:perProjectLimit]
		}
		g.HasMore = g.TotalCount > len(g.Sessions)
		g.LastActivityAt = g.Sessions[0].LastActivityAt
		out = append(out, *g)
	}

	sort.Slice(out, func(i, j int) bool {
		return out[i].LastActivityAt > out[j].LastActivityAt
	})
	return out, nil
}

// SearchHistory searches persisted sessions across all registered providers matching query tokens.
func (m *Manager) SearchHistory(ctx context.Context, cwd, query string, limit int) ([]protocol.HistorySessionSummary, error) {
	tokens := strings.Fields(strings.ToLower(strings.TrimSpace(query)))
	if len(tokens) == 0 {
		return []protocol.HistorySessionSummary{}, nil
	}
	if limit <= 0 {
		limit = 30
	}
	activeByFile := m.activeSessionsByFile()

	var all []protocol.HistorySessionSummary
	for _, p := range m.providers {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		if hs, ok := p.(provider.HistorySearcher); ok {
			items, err := hs.SearchHistory(ctx, provider.SearchHistoryOptions{
				Cwd:   cwd,
				Query: query,
				Limit: limit,
			})
			if err != nil {
				if ctx.Err() != nil {
					return nil, ctx.Err()
				}
				continue
			}
			all = append(all, items...)
			continue
		}
		// Fallback for providers without dedicated disk search.
		items, err := p.ListHistory(ctx, provider.ListHistoryOptions{Cwd: cwd, Limit: 200})
		if err != nil {
			continue
		}
		for _, item := range items {
			haystack := strings.ToLower(strings.Join([]string{
				item.Title, item.Cwd, item.FirstPromptPreview, item.LastPromptPreview, item.Model,
			}, " "))
			matched := true
			for _, tok := range tokens {
				if !strings.Contains(haystack, tok) {
					matched = false
					break
				}
			}
			if matched {
				all = append(all, item)
			}
		}
	}

	overlayActiveStatus(all, activeByFile)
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

func (m *Manager) activeSessionsByFile() map[string]protocol.ActiveSessionState {
	m.mu.RLock()
	live := make([]*managedSession, 0, len(m.sessions))
	for _, ms := range m.sessions {
		live = append(live, ms)
	}
	m.mu.RUnlock()

	activeByFile := make(map[string]protocol.ActiveSessionState, len(live))
	for _, ms := range live {
		st := ms.stateSnapshot()
		if st.SessionFile != "" {
			activeByFile[st.SessionFile] = st
		}
	}
	return activeByFile
}

func overlayActiveStatus(sessions []protocol.HistorySessionSummary, activeByFile map[string]protocol.ActiveSessionState) {
	for i := range sessions {
		if st, ok := activeByFile[sessions[i].SessionFile]; ok {
			sessions[i].IsActive = true
			sessions[i].IsRunning = st.IsStreaming || st.IsCompacting
		}
	}
}

func groupSessionsByCwd(items []protocol.HistorySessionSummary, perProjectLimit int) []protocol.HistoryProjectGroup {
	byCwd := make(map[string]*protocol.HistoryProjectGroup)
	for _, item := range items {
		g, ok := byCwd[item.Cwd]
		if !ok {
			g = &protocol.HistoryProjectGroup{Cwd: item.Cwd}
			byCwd[item.Cwd] = g
		}
		g.Sessions = append(g.Sessions, item)
		g.TotalCount++
	}
	out := make([]protocol.HistoryProjectGroup, 0, len(byCwd))
	for _, g := range byCwd {
		sort.Slice(g.Sessions, func(i, j int) bool {
			return g.Sessions[i].LastActivityAt > g.Sessions[j].LastActivityAt
		})
		if perProjectLimit > 0 && len(g.Sessions) > perProjectLimit {
			g.Sessions = g.Sessions[:perProjectLimit]
		}
		g.HasMore = g.TotalCount > len(g.Sessions)
		g.LastActivityAt = g.Sessions[0].LastActivityAt
		out = append(out, *g)
	}
	return out
}

// ListActive returns all currently live sessions in memory.
func (m *Manager) ListActive() []protocol.ActiveSessionState {
	m.mu.RLock()
	live := make([]*managedSession, 0, len(m.sessions))
	for _, ms := range m.sessions {
		live = append(live, ms)
	}
	m.mu.RUnlock()

	out := make([]protocol.ActiveSessionState, 0, len(live))
	for _, ms := range live {
		out = append(out, ms.stateSnapshot())
	}
	return out
}

// OpenSession launches a new session or resumes/reuses an existing session by sessionFile.
//
// When reopening an existing sessionFile whose provider supports direct disk transcript reading,
// OpenSession returns the latest page of messages + full turn index immediately (milliseconds)
// while booting and hydrating the agent subprocess asynchronously in the background.
func (m *Manager) OpenSession(ctx context.Context, req protocol.OpenSessionRequest) (protocol.SessionSnapshotResponse, error) {
	if strings.TrimSpace(req.Cwd) == "" {
		return protocol.SessionSnapshotResponse{}, errors.New("cwd is required")
	}

	// Deduplicate by sessionFile if already active (or hydrating) in memory.
	if req.SessionFile != "" {
		var existing *managedSession
		m.mu.RLock()
		for _, ms := range m.sessions {
			if ms.matchesSessionFile(req.SessionFile) {
				existing = ms
				break
			}
		}
		m.mu.RUnlock()
		if existing != nil {
			existing.touch()
			return existing.pagedSnapshot(DefaultPageLimit), nil
		}
	}

	prov, err := m.getProvider(req.Provider)
	if err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}

	// Fast path: read transcript directly from disk and hydrate provider subprocess asynchronously.
	if req.SessionFile != "" {
		if reader, ok := prov.(provider.TranscriptReader); ok {
			if diskMsgs, rerr := reader.ReadSessionFile(req.SessionFile); rerr == nil {
				sessionID := uuid.NewString()
				thinking := strings.TrimSpace(req.ThinkingLevel)
				if thinking == "" {
					thinking = "medium"
				}
				startCtx, startCancel := context.WithCancel(context.Background())
				ms := &managedSession{
					sessionID:    sessionID,
					providerName: prov.Name(),
					cwd:          req.Cwd,
					sessionFile:  req.SessionFile,
					readyCh:      make(chan struct{}),
					startCancel:  startCancel,
					initState: protocol.ActiveSessionState{
						SessionID:     sessionID,
						Provider:      prov.Name(),
						Cwd:           req.Cwd,
						SessionFile:   req.SessionFile,
						ThinkingLevel: thinking,
						Hydrating:     true,
						MessageCount:  len(diskMsgs),
					},
					messages:   diskMsgs,
					lastActive: time.Now(),
					subs:       make(map[uint64]func(protocol.ServerEvent)),
				}

				m.mu.Lock()
				// Re-check deduplication under write lock in case two concurrent open requests raced.
				for _, cur := range m.sessions {
					if cur.matchesSessionFile(req.SessionFile) {
						m.mu.Unlock()
						startCancel()
						cur.touch()
						return cur.pagedSnapshot(DefaultPageLimit), nil
					}
				}
				m.sessions[sessionID] = ms
				m.mu.Unlock()

				go m.hydrateAsync(ms, prov, startCtx, provider.StartSessionInput{
					SessionID:     sessionID,
					Cwd:           req.Cwd,
					SessionFile:   req.SessionFile,
					Model:         req.Model,
					ThinkingLevel: req.ThinkingLevel,
				})

				return ms.pagedSnapshot(DefaultPageLimit), nil
			}
		}
	}

	// Synchronous path: new sessions or providers without direct disk transcript reading.
	rt, err := prov.StartSession(ctx, provider.StartSessionInput{
		Cwd:           req.Cwd,
		SessionFile:   req.SessionFile,
		Model:         req.Model,
		ThinkingLevel: req.ThinkingLevel,
	})
	if err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}

	history, err := rt.GetHistory(ctx)
	if err != nil {
		history = []protocol.ChatMessage{}
	}

	readyCh := make(chan struct{})
	close(readyCh)
	st := rt.State()
	ms := &managedSession{
		sessionID:    rt.SessionID(),
		providerName: rt.ProviderName(),
		cwd:          rt.Cwd(),
		sessionFile:  st.SessionFile,
		readyCh:      readyCh,
		runtime:      rt,
		initState:    st,
		messages:     history,
		lastActive:   time.Now(),
		subs:         make(map[uint64]func(protocol.ServerEvent)),
	}
	ms.unsub = rt.Subscribe(func(ev protocol.ServerEvent) {
		m.handleSessionEvent(ms, ev)
	})

	m.mu.Lock()
	m.sessions[rt.SessionID()] = ms
	m.mu.Unlock()

	return ms.pagedSnapshot(DefaultPageLimit), nil
}

func (m *Manager) hydrateAsync(
	ms *managedSession,
	prov provider.Provider,
	startCtx context.Context,
	input provider.StartSessionInput,
) {
	rt, err := prov.StartSession(startCtx, input)

	ms.mu.Lock()
	if ms.closed {
		ms.mu.Unlock()
		close(ms.readyCh)
		if rt != nil {
			_ = rt.Close()
		}
		return
	}
	if err != nil {
		ms.startErr = err
		ms.initState.Hydrating = false
		subs := snapshotSubsLocked(ms)
		ms.mu.Unlock()
		close(ms.readyCh)

		m.mu.Lock()
		if cur, ok := m.sessions[ms.sessionID]; ok && cur == ms {
			delete(m.sessions, ms.sessionID)
		}
		m.mu.Unlock()

		ev := protocol.ServerEvent{
			Type:      "process_exit",
			SessionID: ms.sessionID,
			Error:     err.Error(),
		}
		for _, fn := range subs {
			fn(ev)
		}
		return
	}

	ms.runtime = rt
	ms.initState.Hydrating = false
	ms.unsub = rt.Subscribe(func(ev protocol.ServerEvent) {
		m.handleSessionEvent(ms, ev)
	})
	subs := snapshotSubsLocked(ms)
	ms.mu.Unlock()

	close(ms.readyCh)

	// Push freshly hydrated state (models, commands, contextUsage, title, hydrating=false) to subscribers.
	st := rt.State()
	st.Hydrating = false
	ev := protocol.ServerEvent{
		Type:      "state_changed",
		SessionID: ms.sessionID,
		State:     &st,
	}
	for _, fn := range subs {
		fn(ev)
	}
}

// GetSession returns the current state and latest message page of an active session.
func (m *Manager) GetSession(sessionID string) (protocol.SessionSnapshotResponse, error) {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}
	ms.touch()
	return ms.pagedSnapshot(DefaultPageLimit), nil
}

// GetSessionMessages returns a paginated slice of historical messages for upward scrolling or turn jumping.
func (m *Manager) GetSessionMessages(sessionID string, before, limit, fromIndex int) (protocol.SessionMessagesResponse, error) {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return protocol.SessionMessagesResponse{}, err
	}
	ms.touch()
	ms.mu.RLock()
	res := SliceMessagesPage(ms.messages, before, limit, fromIndex)
	ms.mu.RUnlock()
	return res, nil
}

// CloseSession gracefully terminates and removes an active session from the pool.
func (m *Manager) CloseSession(sessionID string) error {
	m.mu.Lock()
	ms, ok := m.sessions[sessionID]
	if ok {
		delete(m.sessions, sessionID)
	}
	m.mu.Unlock()
	if !ok {
		return ErrSessionNotFound
	}
	return closeManagedSession(ms, "session closed")
}

// Subscribe attaches a listener to an active session and returns its latest page snapshot + unsubscribe func.
func (m *Manager) Subscribe(sessionID string, fn func(protocol.ServerEvent)) (protocol.SessionSnapshotResponse, func(), error) {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return protocol.SessionSnapshotResponse{}, nil, err
	}
	ms.mu.Lock()
	ms.subSeq++
	id := ms.subSeq
	ms.subs[id] = fn
	ms.lastActive = time.Now()
	page := SliceMessagesPage(ms.messages, -1, DefaultPageLimit, -1)
	rt := ms.runtime
	fallback := ms.initState
	ms.mu.Unlock()

	var st protocol.ActiveSessionState
	if rt != nil {
		st = rt.State()
	} else {
		st = fallback
	}
	snap := protocol.SessionSnapshotResponse{
		State:         st,
		Messages:      page.Messages,
		StartIndex:    page.StartIndex,
		TotalMessages: page.TotalMessages,
		HasMore:       page.HasMore,
		Turns:         page.Turns,
	}

	unsub := func() {
		ms.mu.Lock()
		delete(ms.subs, id)
		ms.mu.Unlock()
	}
	return snap, unsub, nil
}

// Prompt sends a user prompt to an active session (waiting briefly if async hydration is still in flight).
func (m *Manager) Prompt(ctx context.Context, sessionID, message string, images []protocol.ImageAttachment) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	rt, err := ms.waitRuntime(ctx)
	if err != nil {
		return err
	}
	return rt.Prompt(ctx, message, images)
}

// Steer sends a steering message while a session is running.
func (m *Manager) Steer(ctx context.Context, sessionID, message string, images []protocol.ImageAttachment) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	rt, err := ms.waitRuntime(ctx)
	if err != nil {
		return err
	}
	return rt.Steer(ctx, message, images)
}

// Abort aborts an active session's current run.
func (m *Manager) Abort(ctx context.Context, sessionID string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	rt, err := ms.waitRuntime(ctx)
	if err != nil {
		return err
	}
	return rt.Abort(ctx)
}

// Compact manually compacts an active session's context.
func (m *Manager) Compact(ctx context.Context, sessionID, customInstructions string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	rt, err := ms.waitRuntime(ctx)
	if err != nil {
		return err
	}
	return rt.Compact(ctx, customInstructions)
}

// SetModel switches an active session's model.
func (m *Manager) SetModel(ctx context.Context, sessionID, providerName, modelID string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	rt, err := ms.waitRuntime(ctx)
	if err != nil {
		return err
	}
	return rt.SetModel(ctx, providerName, modelID)
}

// SetThinkingLevel updates an active session's thinking level.
func (m *Manager) SetThinkingLevel(ctx context.Context, sessionID, level string) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	rt, err := ms.waitRuntime(ctx)
	if err != nil {
		return err
	}
	return rt.SetThinkingLevel(ctx, level)
}

// RespondExtensionUI forwards a user's answer to a pending extension UI prompt.
func (m *Manager) RespondExtensionUI(ctx context.Context, sessionID string, resp protocol.ExtensionUIResponse) error {
	ms, err := m.lookup(sessionID)
	if err != nil {
		return err
	}
	ms.touch()
	rt, err := ms.waitRuntime(ctx)
	if err != nil {
		return err
	}
	return rt.RespondExtensionUI(ctx, resp)
}

// Shutdown stops the reaper and closes all active provider subprocesses.
func (m *Manager) Shutdown() {
	m.stopOnce.Do(func() {
		close(m.stopCh)
	})
	m.mu.Lock()
	all := make([]*managedSession, 0, len(m.sessions))
	for id, ms := range m.sessions {
		all = append(all, ms)
		delete(m.sessions, id)
	}
	m.mu.Unlock()

	for _, ms := range all {
		_ = closeManagedSession(ms, "")
	}
}

func (m *Manager) lookup(sessionID string) (*managedSession, error) {
	m.mu.RLock()
	ms, ok := m.sessions[sessionID]
	m.mu.RUnlock()
	if !ok {
		return nil, ErrSessionNotFound
	}
	return ms, nil
}

func (m *Manager) handleSessionEvent(ms *managedSession, ev protocol.ServerEvent) {
	ms.mu.Lock()
	ms.lastActive = time.Now()
	if ev.Type == "message_end" && ev.Message != nil {
		ms.messages = append(ms.messages, *ev.Message)
	}
	subs := snapshotSubsLocked(ms)
	ms.mu.Unlock()

	for _, fn := range subs {
		fn(ev)
	}

	if ev.Type == "process_exit" {
		m.mu.Lock()
		if cur, ok := m.sessions[ms.sessionID]; ok && cur == ms {
			delete(m.sessions, ms.sessionID)
		}
		m.mu.Unlock()
	}
}

func (m *Manager) reapLoop() {
	ticker := time.NewTicker(m.cfg.ReapInterval)
	defer ticker.Stop()
	for {
		select {
		case <-m.stopCh:
			return
		case <-ticker.C:
			m.reapIdleOnce()
		}
	}
}

func (m *Manager) reapIdleOnce() {
	now := time.Now()
	var candidates []*managedSession

	m.mu.RLock()
	for _, ms := range m.sessions {
		candidates = append(candidates, ms)
	}
	m.mu.RUnlock()

	var toClose []*managedSession
	for _, ms := range candidates {
		if ms.isHydrating() {
			continue
		}
		st := ms.stateSnapshot()
		if st.IsStreaming || st.IsCompacting || st.PendingExtensionUI != nil {
			continue
		}
		ms.mu.RLock()
		idle := now.Sub(ms.lastActive)
		ms.mu.RUnlock()
		if idle >= m.cfg.IdleTimeout {
			m.mu.Lock()
			if cur, ok := m.sessions[ms.sessionID]; ok && cur == ms {
				delete(m.sessions, ms.sessionID)
				toClose = append(toClose, ms)
			}
			m.mu.Unlock()
		}
	}

	for _, ms := range toClose {
		_ = closeManagedSession(ms, "session recycled after idle timeout")
	}
}

func closeManagedSession(ms *managedSession, notifyReason string) error {
	ms.mu.Lock()
	ms.closed = true
	unsub := ms.unsub
	ms.unsub = nil
	rt := ms.runtime
	cancel := ms.startCancel
	subs := snapshotSubsLocked(ms)
	ms.mu.Unlock()

	if cancel != nil {
		cancel()
	}
	if notifyReason != "" {
		ev := protocol.ServerEvent{
			Type:      "process_exit",
			SessionID: ms.sessionID,
			Error:     notifyReason,
		}
		for _, fn := range subs {
			fn(ev)
		}
	}
	if unsub != nil {
		unsub()
	}
	if rt != nil {
		return rt.Close()
	}
	return nil
}

func snapshotSubsLocked(ms *managedSession) []func(protocol.ServerEvent) {
	subs := make([]func(protocol.ServerEvent), 0, len(ms.subs))
	for _, fn := range ms.subs {
		subs = append(subs, fn)
	}
	return subs
}

func (ms *managedSession) touch() {
	ms.mu.Lock()
	ms.lastActive = time.Now()
	ms.mu.Unlock()
}

func (ms *managedSession) isHydrating() bool {
	select {
	case <-ms.readyCh:
		return false
	default:
		return true
	}
}

func (ms *managedSession) matchesSessionFile(sessionFile string) bool {
	if sessionFile == "" {
		return false
	}
	if ms.sessionFile == sessionFile {
		return true
	}
	ms.mu.RLock()
	rt := ms.runtime
	ms.mu.RUnlock()
	if rt != nil {
		return rt.State().SessionFile == sessionFile
	}
	return false
}

func (ms *managedSession) stateSnapshot() protocol.ActiveSessionState {
	ms.mu.RLock()
	rt := ms.runtime
	fallback := ms.initState
	ms.mu.RUnlock()
	if rt != nil {
		st := rt.State()
		st.Hydrating = false
		return st
	}
	return fallback
}

func (ms *managedSession) waitRuntime(ctx context.Context) (provider.RuntimeSession, error) {
	select {
	case <-ms.readyCh:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	ms.mu.RLock()
	rt := ms.runtime
	closed := ms.closed
	startErr := ms.startErr
	ms.mu.RUnlock()
	if closed {
		return nil, ErrSessionNotFound
	}
	if startErr != nil {
		return nil, startErr
	}
	if rt == nil {
		return nil, ErrSessionNotFound
	}
	return rt, nil
}

func (ms *managedSession) pagedSnapshot(limit int) protocol.SessionSnapshotResponse {
	ms.mu.RLock()
	page := SliceMessagesPage(ms.messages, -1, limit, -1)
	rt := ms.runtime
	fallback := ms.initState
	ms.mu.RUnlock()

	var st protocol.ActiveSessionState
	if rt != nil {
		st = rt.State()
		st.Hydrating = false
	} else {
		st = fallback
	}
	return protocol.SessionSnapshotResponse{
		State:         st,
		Messages:      page.Messages,
		StartIndex:    page.StartIndex,
		TotalMessages: page.TotalMessages,
		HasMore:       page.HasMore,
		Turns:         page.Turns,
	}
}
