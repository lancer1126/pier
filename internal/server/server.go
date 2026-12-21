package server

import (
	"bytes"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gorilla/websocket"

	"pier/internal/hub"
	"pier/internal/manager"
	"pier/internal/protocol"
)

//go:embed all:webdist
var embeddedWebFS embed.FS

const fallbackIndexHTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <title>Pier Daemon</title>
</head>
<body style="font-family:system-ui,-apple-system,sans-serif;padding:2rem;background:#111214;color:#eceef2;">
  <h2 style="margin:0 0 0.5rem;">Pier Daemon is running</h2>
  <p style="color:#8b919e;margin:0;">Frontend assets are not bundled yet. Build <code>web/</code> or start with <code>--dev-proxy http://127.0.0.1:5173</code>.</p>
</body>
</html>`

// Config configures the HTTP + WebSocket daemon server.
type Config struct {
	Version         string
	BuildHash       string
	Distro          string
	Token           string
	DisableAuth     bool
	DevProxyURL     string
	PreferencesPath string
}

// Server serves HTTP REST, WebSocket events, and embedded/proxied frontend assets.
type Server struct {
	cfg      Config
	hub      *hub.Hub
	prefs    *preferencesStore
	mux      *http.ServeMux
	upgrader websocket.Upgrader
	devProxy *httputil.ReverseProxy
	webFS    fs.FS
}

// New constructs a Server backed by a single local Manager.
func New(cfg Config, mgr *manager.Manager) (*Server, error) {
	return NewWithHub(cfg, hub.New(mgr))
}

// NewWithHub constructs a Server backed by a multi-environment Hub.
func NewWithHub(cfg Config, h *hub.Hub) (*Server, error) {
	if cfg.Version == "" {
		cfg.Version = "0.1.0"
	}
	if cfg.Distro == "" {
		cfg.Distro = os.Getenv("WSL_DISTRO_NAME")
	}

	subFS, err := fs.Sub(embeddedWebFS, "webdist")
	if err != nil {
		return nil, fmt.Errorf("sub embedded webdist: %w", err)
	}

	s := &Server{
		cfg:   cfg,
		hub:   h,
		prefs: newPreferencesStore(cfg.PreferencesPath),
		mux:   http.NewServeMux(),
		webFS: subFS,
		upgrader: websocket.Upgrader{
			ReadBufferSize:  4096,
			WriteBufferSize: 4096,
			CheckOrigin: func(r *http.Request) bool {
				return isAllowedOrigin(r)
			},
		},
	}

	if strings.TrimSpace(cfg.DevProxyURL) != "" {
		target, err := url.Parse(cfg.DevProxyURL)
		if err != nil {
			return nil, fmt.Errorf("parse dev proxy url: %w", err)
		}
		s.devProxy = httputil.NewSingleHostReverseProxy(target)
	}

	s.routes()
	return s, nil
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	s.mux.ServeHTTP(w, r)
}

func (s *Server) routes() {
	s.mux.HandleFunc("GET /health", s.handleHealth)
	s.mux.HandleFunc("GET /api/bootstrap", s.handleBootstrap)
	s.mux.HandleFunc("GET /api/preferences", s.requireAuth(s.handleGetPreferences))
	s.mux.HandleFunc("PUT /api/preferences", s.requireAuth(s.handleUpdatePreferences))
	s.mux.HandleFunc("GET /api/environments", s.requireAuth(s.handleListEnvironments))
	s.mux.HandleFunc("GET /api/sessions/history", s.requireAuth(s.handleListHistory))
	s.mux.HandleFunc("GET /api/sessions/history/groups", s.requireAuth(s.handleListHistoryGroups))
	s.mux.HandleFunc("GET /api/sessions/history/search", s.requireAuth(s.handleSearchHistory))
	s.mux.HandleFunc("GET /api/sessions/active", s.requireAuth(s.handleListActive))
	s.mux.HandleFunc("POST /api/sessions/open", s.requireAuth(s.handleOpenSession))
	s.mux.HandleFunc("GET /api/sessions/{id}/messages", s.requireAuth(s.handleGetSessionMessages))
	s.mux.HandleFunc("GET /api/sessions/{id}", s.requireAuth(s.handleGetSession))
	s.mux.HandleFunc("DELETE /api/sessions/{id}", s.requireAuth(s.handleCloseSession))
	s.mux.HandleFunc("GET /api/workspaces/dirs", s.requireAuth(s.handleListDirs))
	s.mux.HandleFunc("GET /api/workspaces/files", s.requireAuth(s.handleSearchFiles))
	s.mux.HandleFunc("POST /api/workspaces/open", s.requireAuth(s.handleOpenDir))
	s.mux.HandleFunc("GET /ws", s.handleWS)
	s.mux.HandleFunc("/", s.handleFrontend)
}

func (s *Server) requireAuth(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if !isAllowedOrigin(r) {
			writeError(w, http.StatusForbidden, "origin not allowed")
			return
		}
		if !s.cfg.DisableAuth {
			tok := extractBearerToken(r)
			if !constantTimeTokenEqual(tok, s.cfg.Token) {
				writeError(w, http.StatusUnauthorized, "unauthorized")
				return
			}
		}
		next(w, r)
	}
}

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, protocol.HealthResponse{
		OK:        true,
		Version:   s.cfg.Version,
		BuildHash: s.cfg.BuildHash,
		Distro:    s.cfg.Distro,
	})
}

func (s *Server) handleBootstrap(w http.ResponseWriter, r *http.Request) {
	if !isAllowedOrigin(r) {
		writeError(w, http.StatusForbidden, "origin not allowed")
		return
	}
	home, _ := os.UserHomeDir()
	defaults := discoverDefaultWorkspaces(home)
	tok := ""
	if !s.cfg.DisableAuth {
		tok = s.cfg.Token
	}
	prefs := s.prefs.Load()
	writeJSON(w, http.StatusOK, protocol.BootstrapResponse{
		Token:             tok,
		Distro:            s.cfg.Distro,
		HomeDir:           home,
		DefaultWorkspaces: defaults,
		DefaultEnvID:      s.hub.DefaultEnvID(),
		Environments:      s.hub.Environments(),
		Preferences:       &prefs,
	})
}

func (s *Server) handleListEnvironments(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"defaultEnvId": s.hub.DefaultEnvID(),
		"environments": s.hub.Environments(),
	})
}

func discoverDefaultWorkspaces(home string) []string {
	candidates := []string{
		"/home/projects",
		filepath.Join(home, "projects"),
		home,
	}
	seen := make(map[string]struct{})
	var out []string
	for _, c := range candidates {
		if c == "" {
			continue
		}
		c = filepath.Clean(c)
		if _, dup := seen[c]; dup {
			continue
		}
		if st, err := os.Stat(c); err == nil && st.IsDir() {
			seen[c] = struct{}{}
			out = append(out, c)
		}
	}
	return out
}

func (s *Server) handleListHistory(w http.ResponseWriter, r *http.Request) {
	envID := r.URL.Query().Get("envId")
	cwd := r.URL.Query().Get("cwd")
	limit := 100
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	offset := 0
	if raw := r.URL.Query().Get("offset"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			offset = n
		}
	}
	page, err := s.hub.ListHistoryPage(r.Context(), envID, cwd, offset, limit)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if page.Sessions == nil {
		page.Sessions = []protocol.HistorySessionSummary{}
	}
	writeJSON(w, http.StatusOK, page)
}

func (s *Server) handleListHistoryGroups(w http.ResponseWriter, r *http.Request) {
	envID := r.URL.Query().Get("envId")
	perProject := 5
	if raw := r.URL.Query().Get("perProject"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			perProject = n
		}
	}
	groups, err := s.hub.ListHistoryGroups(r.Context(), envID, perProject)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if groups == nil {
		groups = []protocol.HistoryProjectGroup{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"groups": groups})
}

func (s *Server) handleSearchHistory(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, map[string]any{"sessions": []protocol.HistorySessionSummary{}})
		return
	}
	envID := r.URL.Query().Get("envId")
	cwd := r.URL.Query().Get("cwd")
	limit := 30
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	items, err := s.hub.SearchHistory(r.Context(), envID, cwd, q, limit)
	if err != nil {
		if errors.Is(err, context.Canceled) {
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	if items == nil {
		items = []protocol.HistorySessionSummary{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": items})
}

func (s *Server) handleListActive(w http.ResponseWriter, r *http.Request) {
	items := s.hub.ListActive(r.Context())
	if items == nil {
		items = []protocol.ActiveSessionState{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"sessions": items})
}

func (s *Server) handleOpenSession(w http.ResponseWriter, r *http.Request) {
	var req protocol.OpenSessionRequest
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid request body: "+err.Error())
		return
	}
	if strings.TrimSpace(req.Cwd) == "" {
		writeError(w, http.StatusBadRequest, "cwd is required")
		return
	}
	snap, err := s.hub.OpenSession(r.Context(), req)
	if err != nil {
		status := http.StatusInternalServerError
		if errors.Is(err, manager.ErrProviderNotFound) || errors.Is(err, hub.ErrEnvironmentNotFound) {
			status = http.StatusBadRequest
		}
		writeError(w, status, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleGetSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	snap, err := s.hub.GetSession(r.Context(), id)
	if err != nil {
		if errors.Is(err, manager.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, snap)
}

func (s *Server) handleGetSessionMessages(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	before := -1
	if raw := r.URL.Query().Get("before"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			before = n
		}
	}
	limit := manager.DefaultPageLimit
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	fromIndex := -1
	if raw := r.URL.Query().Get("fromIndex"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n >= 0 {
			fromIndex = n
		}
	}
	res, err := s.hub.GetSessionMessages(r.Context(), id, before, limit, fromIndex)
	if err != nil {
		if errors.Is(err, manager.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleCloseSession(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.hub.CloseSession(r.Context(), id); err != nil {
		if errors.Is(err, manager.ErrSessionNotFound) {
			writeError(w, http.StatusNotFound, err.Error())
			return
		}
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleListDirs(w http.ResponseWriter, r *http.Request) {
	envID := r.URL.Query().Get("envId")
	res, err := s.hub.ListDirs(r.Context(), envID, r.URL.Query().Get("path"))
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleSearchFiles(w http.ResponseWriter, r *http.Request) {
	envID := r.URL.Query().Get("envId")
	cwd := r.URL.Query().Get("cwd")
	q := r.URL.Query().Get("q")
	limit := 30
	if raw := r.URL.Query().Get("limit"); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil && n > 0 {
			limit = n
		}
	}
	files, err := s.hub.SearchFiles(r.Context(), envID, cwd, q, limit)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"files": files})
}

func (s *Server) handleFrontend(w http.ResponseWriter, r *http.Request) {
	if s.devProxy != nil {
		s.devProxy.ServeHTTP(w, r)
		return
	}

	// Always use URL/io.fs forward-slash path cleaning (filepath.Clean turns '/' into '\' on Windows!).
	cleanURLPath := path.Clean("/" + r.URL.Path)
	reqPath := strings.TrimPrefix(cleanURLPath, "/")
	if reqPath == "" || reqPath == "." {
		s.serveIndexHTML(w)
		return
	}

	// Serve static asset if present in embedded webdist; never serve HTML fallback for missing /assets/*.
	if f, err := s.webFS.Open(reqPath); err == nil {
		st, serr := f.Stat()
		_ = f.Close()
		if serr == nil && !st.IsDir() {
			if reqPath == "index.html" {
				s.serveIndexHTML(w)
				return
			}
			http.FileServer(http.FS(s.webFS)).ServeHTTP(w, r)
			return
		}
	}
	if strings.HasPrefix(reqPath, "assets/") {
		http.NotFound(w, r)
		return
	}

	s.serveIndexHTML(w)
}

func (s *Server) serveIndexHTML(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	raw, err := fs.ReadFile(s.webFS, "index.html")
	if err != nil {
		raw = []byte(fallbackIndexHTML)
	}
	if !s.cfg.DisableAuth && s.cfg.Token != "" {
		meta := fmt.Sprintf(`<meta name="pier-token" content="%s">`, s.cfg.Token)
		if idx := bytes.Index(bytes.ToLower(raw), []byte("</head>")); idx >= 0 {
			var buf bytes.Buffer
			buf.Write(raw[:idx])
			buf.WriteString("  " + meta + "\n")
			buf.Write(raw[idx:])
			raw = buf.Bytes()
		}
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(raw)
}

func (s *Server) handleWS(w http.ResponseWriter, r *http.Request) {
	if !isAllowedOrigin(r) {
		writeError(w, http.StatusForbidden, "origin not allowed")
		return
	}
	if !s.cfg.DisableAuth {
		tok := r.URL.Query().Get("token")
		if tok == "" {
			tok = extractBearerToken(r)
		}
		if !constantTimeTokenEqual(tok, s.cfg.Token) {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
	}

	conn, err := s.upgrader.Upgrade(w, r, nil)
	if err != nil {
		return
	}

	client := &wsClient{
		server: s,
		conn:   conn,
		sendCh: make(chan protocol.ServerEvent, 256),
		subs:   make(map[string]func()),
		closed: make(chan struct{}),
	}
	go client.writeLoop()
	client.readLoop()
}

type wsClient struct {
	server    *Server
	conn      *websocket.Conn
	sendCh    chan protocol.ServerEvent
	subsMu    sync.Mutex
	subs      map[string]func()
	closeOnce sync.Once
	closed    chan struct{}
}

func (c *wsClient) send(ev protocol.ServerEvent) {
	select {
	case <-c.closed:
		return
	default:
	}
	select {
	case c.sendCh <- ev:
	case <-c.closed:
	}
}

func (c *wsClient) sendAck(reqID, sessionID string, err error) {
	if reqID == "" && err == nil {
		return
	}
	ok := err == nil
	ev := protocol.ServerEvent{
		Type:      "ack",
		ReqID:     reqID,
		SessionID: sessionID,
		OK:        &ok,
	}
	if err != nil {
		ev.Error = err.Error()
	}
	c.send(ev)
}

func (c *wsClient) cleanup() {
	c.closeOnce.Do(func() {
		close(c.closed)
		c.subsMu.Lock()
		for id, unsub := range c.subs {
			unsub()
			delete(c.subs, id)
		}
		c.subsMu.Unlock()
		_ = c.conn.Close()
	})
}

func (c *wsClient) writeLoop() {
	defer c.cleanup()
	for {
		select {
		case <-c.closed:
			return
		case ev := <-c.sendCh:
			_ = c.conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
			if err := c.conn.WriteJSON(ev); err != nil {
				return
			}
		}
	}
}

func (c *wsClient) readLoop() {
	defer c.cleanup()
	c.conn.SetReadLimit(32 * 1024 * 1024)
	for {
		var frame protocol.ClientFrame
		if err := c.conn.ReadJSON(&frame); err != nil {
			return
		}
		c.handleFrame(frame)
	}
}

func (c *wsClient) handleFrame(frame protocol.ClientFrame) {
	switch frame.Type {
	case "ping":
		c.send(protocol.ServerEvent{Type: "pong"})

	case "subscribe":
		if frame.SessionID == "" {
			c.sendAck(frame.ReqID, "", errors.New("sessionId is required"))
			return
		}
		c.subsMu.Lock()
		if old, exists := c.subs[frame.SessionID]; exists {
			old()
			delete(c.subs, frame.SessionID)
		}
		c.subsMu.Unlock()

		snap, unsub, err := c.server.hub.Subscribe(context.Background(), frame.SessionID, func(ev protocol.ServerEvent) {
			c.send(ev)
		})
		if err != nil {
			c.sendAck(frame.ReqID, frame.SessionID, err)
			return
		}

		c.subsMu.Lock()
		select {
		case <-c.closed:
			c.subsMu.Unlock()
			unsub()
			return
		default:
			c.subs[frame.SessionID] = unsub
		}
		c.subsMu.Unlock()

		st := snap.State
		skipSafe := frame.SkipSnapshot &&
			(frame.KnownTotalMessages == nil || *frame.KnownTotalMessages == snap.TotalMessages)
		if skipSafe {
			// Avoid duplicating the message payload just received from HTTP /open while still
			// reconciling any async hydration state that completed before subscribe arrived.
			c.send(protocol.ServerEvent{
				Type:      "state_changed",
				SessionID: frame.SessionID,
				State:     &st,
			})
		} else {
			c.send(protocol.ServerEvent{
				Type:          "session_snapshot",
				SessionID:     frame.SessionID,
				State:         &st,
				Messages:      snap.Messages,
				StartIndex:    snap.StartIndex,
				TotalMessages: snap.TotalMessages,
				HasMore:       snap.HasMore,
				Turns:         snap.Turns,
			})
		}
		c.sendAck(frame.ReqID, frame.SessionID, nil)

	case "unsubscribe":
		c.subsMu.Lock()
		if unsub, ok := c.subs[frame.SessionID]; ok {
			unsub()
			delete(c.subs, frame.SessionID)
		}
		c.subsMu.Unlock()
		c.sendAck(frame.ReqID, frame.SessionID, nil)

	case "prompt":
		// Execute in goroutine so long-running prompts never block abort/steer/extension_ui_response/ping.
		go func(f protocol.ClientFrame) {
			err := c.server.hub.Prompt(context.Background(), f.SessionID, f.Message, f.Images)
			c.sendAck(f.ReqID, f.SessionID, err)
		}(frame)

	case "steer":
		go func(f protocol.ClientFrame) {
			err := c.server.hub.Steer(context.Background(), f.SessionID, f.Message, f.Images)
			c.sendAck(f.ReqID, f.SessionID, err)
		}(frame)

	case "abort":
		go func(f protocol.ClientFrame) {
			err := c.server.hub.Abort(context.Background(), f.SessionID)
			c.sendAck(f.ReqID, f.SessionID, err)
		}(frame)

	case "compact":
		go func(f protocol.ClientFrame) {
			err := c.server.hub.Compact(context.Background(), f.SessionID, f.CustomInstructions)
			c.sendAck(f.ReqID, f.SessionID, err)
		}(frame)

	case "set_model":
		go func(f protocol.ClientFrame) {
			err := c.server.hub.SetModel(context.Background(), f.SessionID, f.Provider, f.ModelID)
			c.sendAck(f.ReqID, f.SessionID, err)
		}(frame)

	case "set_thinking_level":
		go func(f protocol.ClientFrame) {
			err := c.server.hub.SetThinkingLevel(context.Background(), f.SessionID, f.Level)
			c.sendAck(f.ReqID, f.SessionID, err)
		}(frame)

	case "extension_ui_response":
		go func(f protocol.ClientFrame) {
			err := c.server.hub.RespondExtensionUI(context.Background(), f.SessionID, protocol.ExtensionUIResponse{
				ID:        f.ID,
				Value:     f.Value,
				Confirmed: f.Confirmed,
				Cancelled: f.Cancelled,
			})
			c.sendAck(f.ReqID, f.SessionID, err)
		}(frame)

	default:
		c.sendAck(frame.ReqID, frame.SessionID, fmt.Errorf("unknown frame type %q", frame.Type))
	}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, map[string]string{"error": msg})
}
