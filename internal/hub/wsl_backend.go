package hub

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"hash/fnv"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
	"unicode/utf16"

	"github.com/gorilla/websocket"

	"pier/internal/protocol"
)

// RemoteBackend abstracts a remote Pier daemon instance (such as an embedded WSL pierd).
type RemoteBackend interface {
	Env() protocol.EnvironmentInfo
	IsRunning() bool
	EnsureReady(ctx context.Context) error
	ListHistory(ctx context.Context, cwd string, limit int) ([]protocol.HistorySessionSummary, error)
	ListHistoryPage(ctx context.Context, cwd string, offset, limit int) (protocol.HistoryListResponse, error)
	ListHistoryGroups(ctx context.Context, perProjectLimit int) ([]protocol.HistoryProjectGroup, error)
	SearchHistory(ctx context.Context, cwd, query string, limit int) ([]protocol.HistorySessionSummary, error)
	ListActive(ctx context.Context) ([]protocol.ActiveSessionState, error)
	OpenSession(ctx context.Context, req protocol.OpenSessionRequest) (protocol.SessionSnapshotResponse, error)
	GetSession(ctx context.Context, remoteSessionID string) (protocol.SessionSnapshotResponse, error)
	GetSessionMessages(ctx context.Context, remoteSessionID string, before, limit, fromIndex int) (protocol.SessionMessagesResponse, error)
	CloseSession(ctx context.Context, remoteSessionID string) error
	ListDirs(ctx context.Context, path string) (protocol.ListDirsResponse, error)
	SearchFiles(ctx context.Context, cwd, q string, limit int) ([]string, error)
	Subscribe(ctx context.Context, remoteSessionID string, fn func(protocol.ServerEvent)) (protocol.SessionSnapshotResponse, func(), error)
	SendCommand(ctx context.Context, frame protocol.ClientFrame) error
	Close()
}

// DiscoverWSLDistros invokes `wsl.exe -l -q` and returns installed WSL distribution names.
func DiscoverWSLDistros(ctx context.Context) []string {
	cctx, cancel := context.WithTimeout(ctx, 4*time.Second)
	defer cancel()
	cmd := exec.CommandContext(cctx, "wsl.exe", "-l", "-q")
	hideCmdWindow(cmd)
	out, err := cmd.Output()
	if err != nil {
		return nil
	}
	return parseWSLListOutput(out)
}

// parseWSLListOutput handles both UTF-16LE (Windows wsl.exe default) and UTF-8 outputs.
func parseWSLListOutput(raw []byte) []string {
	var text string
	if bytes.Contains(raw, []byte{0}) && len(raw)%2 == 0 {
		// Decode UTF-16LE
		u16 := make([]uint16, 0, len(raw)/2)
		for i := 0; i+1 < len(raw); i += 2 {
			v := uint16(raw[i]) | uint16(raw[i+1])<<8
			if i == 0 && v == 0xFEFF {
				continue
			}
			u16 = append(u16, v)
		}
		text = string(utf16.Decode(u16))
	} else {
		text = string(raw)
	}

	var distros []string
	seen := make(map[string]struct{})
	for _, line := range strings.Split(text, "\n") {
		name := strings.TrimSpace(strings.Trim(line, "\r\x00"))
		if name == "" {
			continue
		}
		// Skip Docker Desktop internal helper distros
		lower := strings.ToLower(name)
		if strings.HasPrefix(lower, "docker-desktop") {
			continue
		}
		if _, dup := seen[name]; dup {
			continue
		}
		seen[name] = struct{}{}
		distros = append(distros, name)
	}
	return distros
}

// WSLBackendConfig configures an auto-deployed embedded WSL pierd backend.
type WSLBackendConfig struct {
	Distro     string
	PierdGZ    []byte // gzip-compressed Linux pierd binary embedded in pier.exe
	Port       int    // optional; deterministic port assigned if 0
	VersionTag string // expected version/build tag; derived from PierdGZ sha256 if empty
}

// WSLBackend deploys, launches, and bridges HTTP+WS traffic to a Linux pierd running inside one WSL distro.
type WSLBackend struct {
	distro     string
	envID      string
	envLabel   string
	pierdGZ    []byte
	buildHash  string
	port       int
	baseURL    string
	httpClient *http.Client

	startMu    sync.Mutex
	stateMu    sync.RWMutex
	token      string
	homeDir    string
	running    bool
	closed     bool
	deployFunc func(context.Context) error

	// Upstream WS bridge to the WSL pierd
	wsMu      sync.Mutex
	wsConn    *websocket.Conn
	wsWriteMu sync.Mutex
	wsStop    chan struct{}
	subSeq    uint64
	subs      map[string]map[uint64]func(protocol.ServerEvent) // remoteSessionID -> subID -> fn
}

// NewWSLBackend creates a lazy WSL backend that deploys the embedded pierd on first use.
func NewWSLBackend(cfg WSLBackendConfig) *WSLBackend {
	port := cfg.Port
	if port <= 0 {
		port = deterministicWSLPort(cfg.Distro)
	}
	hash := cfg.VersionTag
	if hash == "" && len(cfg.PierdGZ) > 0 {
		sum := sha256.Sum256(cfg.PierdGZ)
		hash = hex.EncodeToString(sum[:6])
	}
	if hash == "" {
		hash = "dev"
	}
	b := &WSLBackend{
		distro:     cfg.Distro,
		envID:      MakeWSLEnvID(cfg.Distro),
		envLabel:   "WSL · " + cfg.Distro,
		pierdGZ:    cfg.PierdGZ,
		buildHash:  hash,
		port:       port,
		baseURL:    fmt.Sprintf("http://127.0.0.1:%d", port),
		httpClient: &http.Client{Timeout: 60 * time.Second},
		subs:       make(map[string]map[uint64]func(protocol.ServerEvent)),
	}
	b.deployFunc = b.deployAndStart
	return b
}

func deterministicWSLPort(distro string) int {
	h := fnv.New32a()
	_, _ = h.Write([]byte(strings.ToLower(distro)))
	return 19540 + int(h.Sum32()%400)
}

func (b *WSLBackend) Env() protocol.EnvironmentInfo {
	b.stateMu.RLock()
	running := b.running
	homeDir := b.homeDir
	b.stateMu.RUnlock()
	return protocol.EnvironmentInfo{
		ID:        b.envID,
		Kind:      "wsl",
		Label:     b.envLabel,
		Distro:    b.distro,
		HomeDir:   homeDir,
		Available: true,
		Running:   running,
	}
}

func (b *WSLBackend) IsRunning() bool {
	b.stateMu.RLock()
	defer b.stateMu.RUnlock()
	return b.running
}

func (b *WSLBackend) getToken() string {
	b.stateMu.RLock()
	defer b.stateMu.RUnlock()
	return b.token
}

func (b *WSLBackend) isClosed() bool {
	b.stateMu.RLock()
	defer b.stateMu.RUnlock()
	return b.closed
}

// EnsureReady verifies the WSL pierd is healthy with matching build hash, or deploys and starts it silently.
// Note: startMu serializes deployment while stateMu is only held briefly for memory reads/writes so Env()/IsRunning() never block.
func (b *WSLBackend) EnsureReady(ctx context.Context) error {
	b.startMu.Lock()
	defer b.startMu.Unlock()

	if b.isClosed() {
		return errors.New("wsl backend closed")
	}

	if b.checkHealth(ctx) {
		if b.getToken() != "" {
			b.stateMu.Lock()
			b.running = true
			b.stateMu.Unlock()
			return nil
		}
		if err := b.fetchBootstrap(ctx); err == nil {
			b.stateMu.Lock()
			b.running = true
			b.stateMu.Unlock()
			return nil
		}
	}

	if err := b.deployFunc(ctx); err != nil {
		b.stateMu.Lock()
		b.running = false
		b.stateMu.Unlock()
		return err
	}

	deadline := time.Now().Add(12 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		if b.isClosed() {
			return errors.New("wsl backend closed")
		}
		if b.checkHealth(ctx) {
			if err := b.fetchBootstrap(ctx); err == nil {
				b.stateMu.Lock()
				b.running = true
				b.stateMu.Unlock()
				return nil
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	return fmt.Errorf("WSL daemon (%s) did not become healthy at %s within 12s", b.distro, b.baseURL)
}

func (b *WSLBackend) checkHealth(ctx context.Context) bool {
	cctx, cancel := context.WithTimeout(ctx, 700*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, b.baseURL+"/health", nil)
	if err != nil {
		return false
	}
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var hr protocol.HealthResponse
	if err := json.NewDecoder(resp.Body).Decode(&hr); err != nil || !hr.OK {
		return false
	}
	// When running with an embedded pierd binary, require exact buildHash match so upgrades always replace stale daemons.
	if len(b.pierdGZ) > 0 && hr.BuildHash != b.buildHash {
		return false
	}
	return true
}

func (b *WSLBackend) fetchBootstrap(ctx context.Context) error {
	cctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(cctx, http.MethodGet, b.baseURL+"/api/bootstrap", nil)
	if err != nil {
		return err
	}
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return fmt.Errorf("wsl bootstrap status %d", resp.StatusCode)
	}
	var br protocol.BootstrapResponse
	if err := json.NewDecoder(resp.Body).Decode(&br); err != nil {
		return err
	}
	b.stateMu.Lock()
	if br.Token != "" {
		b.token = br.Token
	}
	if br.HomeDir != "" {
		b.homeDir = br.HomeDir
	}
	b.stateMu.Unlock()
	return nil
}

func (b *WSLBackend) deployAndStart(ctx context.Context) error {
	tok := b.getToken()
	if tok == "" {
		buf := make([]byte, 32)
		if _, err := rand.Read(buf); err != nil {
			return err
		}
		tok = hex.EncodeToString(buf)
		b.stateMu.Lock()
		b.token = tok
		b.stateMu.Unlock()
	}

	binName := "pierd-" + b.buildHash
	binRel := "$HOME/.local/share/pier/" + binName
	tokRel := fmt.Sprintf("$HOME/.local/share/pier/bridge-%d.token", b.port)
	pidRel := fmt.Sprintf("$HOME/.local/share/pier/bridge-%d.pid", b.port)
	logPath := fmt.Sprintf("/tmp/pierd-%d.log", b.port)

	// 1. Deploy embedded pierd binary into WSL if missing.
	if len(b.pierdGZ) > 0 {
		checkCmd := exec.CommandContext(ctx, "wsl.exe", "-d", b.distro, "--", "bash", "-lc",
			fmt.Sprintf(`test -x "%s"`, binRel))
		hideCmdWindow(checkCmd)
		if err := checkCmd.Run(); err != nil {
			deployScript := fmt.Sprintf(
				`set -e; mkdir -p "$HOME/.local/share/pier"; gunzip -c > "%s.tmp"; chmod 755 "%s.tmp"; mv -f "%s.tmp" "%s"`,
				binRel, binRel, binRel, binRel,
			)
			deployCmd := exec.CommandContext(ctx, "wsl.exe", "-d", b.distro, "--", "bash", "-lc", deployScript)
			hideCmdWindow(deployCmd)
			deployCmd.Stdin = bytes.NewReader(b.pierdGZ)
			if out, derr := deployCmd.CombinedOutput(); derr != nil {
				return fmt.Errorf("deploy embedded pierd into WSL %s failed: %w (%s)", b.distro, derr, strings.TrimSpace(string(out)))
			}
		}
	}

	// 2. Gracefully stop any stale pierd occupying this bridge port, write token, and launch the matching build.
	// Pass script over stdin (`bash -s`) to avoid Windows->WSL argv quoting pitfalls, and use `setsid` so
	// pierd survives after wsl.exe exits.
	launchScript := buildWSLLaunchScript(tok, tokRel, pidRel, binRel, b.port, b.buildHash, logPath)
	launchCmd := exec.CommandContext(ctx, "wsl.exe", "-d", b.distro, "--", "bash", "-s")
	hideCmdWindow(launchCmd)
	launchCmd.Stdin = strings.NewReader(launchScript)
	if out, err := launchCmd.CombinedOutput(); err != nil {
		return fmt.Errorf("launch pierd in WSL %s failed: %w (%s)", b.distro, err, strings.TrimSpace(string(out)))
	}
	return nil
}

func buildWSLLaunchScript(tok, tokRel, pidRel, binRel string, port int, buildHash, logPath string) string {
	return fmt.Sprintf(
		`set -e
mkdir -p "$HOME/.local/share/pier"
if [ -f "%s" ]; then
  OLD_PID="$(cat "%s" 2>/dev/null || true)"
  if [ -n "$OLD_PID" ] && [ "$OLD_PID" != "$$" ] && [ "$OLD_PID" != "$PPID" ]; then
    kill "$OLD_PID" 2>/dev/null || true
  fi
fi
for p in $(pgrep -f '^[^ ]*pierd.*--addr 127\.0\.0\.1:%d([[:space:]]|$)' 2>/dev/null || true); do
  if [ "$p" != "$$" ] && [ "$p" != "$PPID" ]; then
    kill "$p" 2>/dev/null || true
  fi
done
sleep 0.25
umask 077
printf '%%s\n' '%s' > "%s"
export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"
if [ -d "$HOME/.nvm/versions/node" ]; then
  LATEST_NODE="$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n 1 || true)"
  if [ -n "$LATEST_NODE" ]; then
    export PATH="$LATEST_NODE:$PATH"
  fi
fi
BIN="%s"
if [ ! -x "$BIN" ]; then
  BIN="$(command -v pierd || echo "$HOME/.local/bin/pierd")"
fi
if [ ! -x "$BIN" ]; then
  echo "pierd binary not found in WSL" >&2
  exit 127
fi
if command -v setsid >/dev/null 2>&1; then
  setsid "$BIN" --addr "127.0.0.1:%d" --token-file "%s" --build-hash "%s" >"%s" 2>&1 </dev/null &
else
  nohup "$BIN" --addr "127.0.0.1:%d" --token-file "%s" --build-hash "%s" >"%s" 2>&1 </dev/null &
fi
echo $! > "%s"
`,
		pidRel, pidRel, port, tok, tokRel, binRel,
		port, tokRel, buildHash, logPath,
		port, tokRel, buildHash, logPath,
		pidRel,
	)
}

func (b *WSLBackend) doJSON(ctx context.Context, method, path string, body any, out any) error {
	if err := b.EnsureReady(ctx); err != nil {
		return err
	}
	var bodyReader io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			return err
		}
		bodyReader = bytes.NewReader(raw)
	}
	req, err := http.NewRequestWithContext(ctx, method, b.baseURL+path, bodyReader)
	if err != nil {
		return err
	}
	if tok := b.getToken(); tok != "" {
		req.Header.Set("Authorization", "Bearer "+tok)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := b.httpClient.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		var errBody struct {
			Error string `json:"error"`
		}
		_ = json.NewDecoder(resp.Body).Decode(&errBody)
		if errBody.Error != "" {
			return errors.New(errBody.Error)
		}
		return fmt.Errorf("wsl daemon %s %s failed: HTTP %d", method, path, resp.StatusCode)
	}
	if out != nil {
		return json.NewDecoder(resp.Body).Decode(out)
	}
	return nil
}

func (b *WSLBackend) ListHistory(ctx context.Context, cwd string, limit int) ([]protocol.HistorySessionSummary, error) {
	page, err := b.ListHistoryPage(ctx, cwd, 0, limit)
	if err != nil {
		return nil, err
	}
	return page.Sessions, nil
}

func (b *WSLBackend) ListHistoryPage(ctx context.Context, cwd string, offset, limit int) (protocol.HistoryListResponse, error) {
	q := url.Values{}
	if cwd != "" {
		q.Set("cwd", cwd)
	}
	if offset > 0 {
		q.Set("offset", strconv.Itoa(offset))
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	path := "/api/sessions/history"
	if enc := q.Encode(); enc != "" {
		path += "?" + enc
	}
	var res protocol.HistoryListResponse
	if err := b.doJSON(ctx, http.MethodGet, path, nil, &res); err != nil {
		return protocol.HistoryListResponse{}, err
	}
	for i := range res.Sessions {
		res.Sessions[i].EnvID = b.envID
		res.Sessions[i].EnvLabel = b.envLabel
	}
	if res.Sessions == nil {
		res.Sessions = []protocol.HistorySessionSummary{}
	}
	return res, nil
}

func (b *WSLBackend) ListHistoryGroups(ctx context.Context, perProjectLimit int) ([]protocol.HistoryProjectGroup, error) {
	path := "/api/sessions/history/groups"
	if perProjectLimit > 0 {
		path += "?perProject=" + strconv.Itoa(perProjectLimit)
	}
	var res struct {
		Groups []protocol.HistoryProjectGroup `json:"groups"`
	}
	if err := b.doJSON(ctx, http.MethodGet, path, nil, &res); err != nil {
		return nil, err
	}
	for i := range res.Groups {
		res.Groups[i].EnvID = b.envID
		res.Groups[i].EnvLabel = b.envLabel
		for j := range res.Groups[i].Sessions {
			res.Groups[i].Sessions[j].EnvID = b.envID
			res.Groups[i].Sessions[j].EnvLabel = b.envLabel
		}
	}
	if res.Groups == nil {
		res.Groups = []protocol.HistoryProjectGroup{}
	}
	return res.Groups, nil
}

func (b *WSLBackend) SearchHistory(ctx context.Context, cwd, query string, limit int) ([]protocol.HistorySessionSummary, error) {
	q := url.Values{}
	q.Set("q", query)
	if cwd != "" {
		q.Set("cwd", cwd)
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	path := "/api/sessions/history/search?" + q.Encode()
	var res struct {
		Sessions []protocol.HistorySessionSummary `json:"sessions"`
	}
	if err := b.doJSON(ctx, http.MethodGet, path, nil, &res); err != nil {
		return nil, err
	}
	for i := range res.Sessions {
		res.Sessions[i].EnvID = b.envID
		res.Sessions[i].EnvLabel = b.envLabel
	}
	if res.Sessions == nil {
		res.Sessions = []protocol.HistorySessionSummary{}
	}
	return res.Sessions, nil
}

func (b *WSLBackend) ListActive(ctx context.Context) ([]protocol.ActiveSessionState, error) {
	var res struct {
		Sessions []protocol.ActiveSessionState `json:"sessions"`
	}
	if err := b.doJSON(ctx, http.MethodGet, "/api/sessions/active", nil, &res); err != nil {
		return nil, err
	}
	for i := range res.Sessions {
		res.Sessions[i].SessionID = EncodeScopedSessionID(b.envID, res.Sessions[i].SessionID)
		res.Sessions[i].EnvID = b.envID
		res.Sessions[i].EnvLabel = b.envLabel
	}
	return res.Sessions, nil
}

func (b *WSLBackend) OpenSession(ctx context.Context, req protocol.OpenSessionRequest) (protocol.SessionSnapshotResponse, error) {
	wireReq := req
	wireReq.EnvID = ""
	var snap protocol.SessionSnapshotResponse
	if err := b.doJSON(ctx, http.MethodPost, "/api/sessions/open", wireReq, &snap); err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}
	snap.State.SessionID = EncodeScopedSessionID(b.envID, snap.State.SessionID)
	snap.State.EnvID = b.envID
	snap.State.EnvLabel = b.envLabel
	return snap, nil
}

func (b *WSLBackend) GetSession(ctx context.Context, remoteSessionID string) (protocol.SessionSnapshotResponse, error) {
	var snap protocol.SessionSnapshotResponse
	if err := b.doJSON(ctx, http.MethodGet, "/api/sessions/"+url.PathEscape(remoteSessionID), nil, &snap); err != nil {
		return protocol.SessionSnapshotResponse{}, err
	}
	snap.State.SessionID = EncodeScopedSessionID(b.envID, snap.State.SessionID)
	snap.State.EnvID = b.envID
	snap.State.EnvLabel = b.envLabel
	return snap, nil
}

func (b *WSLBackend) GetSessionMessages(ctx context.Context, remoteSessionID string, before, limit, fromIndex int) (protocol.SessionMessagesResponse, error) {
	q := url.Values{}
	if before >= 0 {
		q.Set("before", strconv.Itoa(before))
	}
	if limit > 0 {
		q.Set("limit", strconv.Itoa(limit))
	}
	if fromIndex >= 0 {
		q.Set("fromIndex", strconv.Itoa(fromIndex))
	}
	path := "/api/sessions/" + url.PathEscape(remoteSessionID) + "/messages"
	if enc := q.Encode(); enc != "" {
		path += "?" + enc
	}
	var res protocol.SessionMessagesResponse
	if err := b.doJSON(ctx, http.MethodGet, path, nil, &res); err != nil {
		return protocol.SessionMessagesResponse{}, err
	}
	return res, nil
}

func (b *WSLBackend) CloseSession(ctx context.Context, remoteSessionID string) error {
	return b.doJSON(ctx, http.MethodDelete, "/api/sessions/"+url.PathEscape(remoteSessionID), nil, nil)
}

func (b *WSLBackend) ListDirs(ctx context.Context, path string) (protocol.ListDirsResponse, error) {
	q := url.Values{}
	if path != "" {
		q.Set("path", path)
	}
	p := "/api/workspaces/dirs"
	if enc := q.Encode(); enc != "" {
		p += "?" + enc
	}
	var res protocol.ListDirsResponse
	if err := b.doJSON(ctx, http.MethodGet, p, nil, &res); err != nil {
		return protocol.ListDirsResponse{}, err
	}
	return res, nil
}

func (b *WSLBackend) SearchFiles(ctx context.Context, cwd, q string, limit int) ([]string, error) {
	vals := url.Values{}
	vals.Set("cwd", cwd)
	if q != "" {
		vals.Set("q", q)
	}
	if limit > 0 {
		vals.Set("limit", strconv.Itoa(limit))
	}
	var res struct {
		Files []string `json:"files"`
	}
	if err := b.doJSON(ctx, http.MethodGet, "/api/workspaces/files?"+vals.Encode(), nil, &res); err != nil {
		return nil, err
	}
	return res.Files, nil
}

func (b *WSLBackend) ensureWS(ctx context.Context) error {
	if err := b.EnsureReady(ctx); err != nil {
		return err
	}
	b.wsMu.Lock()
	if b.wsConn != nil {
		b.wsMu.Unlock()
		return nil
	}
	b.wsMu.Unlock()

	tok := b.getToken()

	wsURL := strings.Replace(b.baseURL, "http://", "ws://", 1) + "/ws?token=" + url.QueryEscape(tok)
	conn, _, err := websocket.DefaultDialer.DialContext(ctx, wsURL, nil)
	if err != nil {
		return fmt.Errorf("dial WSL ws (%s): %w", b.distro, err)
	}

	b.wsMu.Lock()
	if b.wsConn != nil {
		b.wsMu.Unlock()
		_ = conn.Close()
		return nil
	}
	b.wsConn = conn
	b.wsStop = make(chan struct{})
	stopCh := b.wsStop
	existingIDs := make([]string, 0, len(b.subs))
	for rid := range b.subs {
		existingIDs = append(existingIDs, rid)
	}
	b.wsMu.Unlock()

	go b.readWSLoop(conn, stopCh)
	for _, rid := range existingIDs {
		_ = b.writeWS(protocol.ClientFrame{Type: "subscribe", SessionID: rid})
	}
	return nil
}

func (b *WSLBackend) readWSLoop(conn *websocket.Conn, stopCh chan struct{}) {
	defer func() {
		_ = conn.Close()
		b.wsMu.Lock()
		if b.wsConn == conn {
			b.wsConn = nil
		}
		b.wsMu.Unlock()
	}()

	for {
		select {
		case <-stopCh:
			return
		default:
		}
		var ev protocol.ServerEvent
		if err := conn.ReadJSON(&ev); err != nil {
			return
		}
		remoteID := ev.SessionID
		if remoteID == "" {
			continue
		}
		scopedID := EncodeScopedSessionID(b.envID, remoteID)
		ev.SessionID = scopedID
		if ev.State != nil {
			ev.State.SessionID = scopedID
			ev.State.EnvID = b.envID
			ev.State.EnvLabel = b.envLabel
		}

		b.wsMu.Lock()
		subMap := b.subs[remoteID]
		fns := make([]func(protocol.ServerEvent), 0, len(subMap))
		for _, fn := range subMap {
			fns = append(fns, fn)
		}
		b.wsMu.Unlock()

		for _, fn := range fns {
			fn(ev)
		}
	}
}

func (b *WSLBackend) writeWS(frame protocol.ClientFrame) error {
	b.wsMu.Lock()
	conn := b.wsConn
	b.wsMu.Unlock()
	if conn == nil {
		return errors.New("wsl websocket not connected")
	}
	b.wsWriteMu.Lock()
	defer b.wsWriteMu.Unlock()
	_ = conn.SetWriteDeadline(time.Now().Add(15 * time.Second))
	return conn.WriteJSON(frame)
}

func (b *WSLBackend) Subscribe(ctx context.Context, remoteSessionID string, fn func(protocol.ServerEvent)) (protocol.SessionSnapshotResponse, func(), error) {
	if err := b.ensureWS(ctx); err != nil {
		return protocol.SessionSnapshotResponse{}, nil, err
	}
	snap, err := b.GetSession(ctx, remoteSessionID)
	if err != nil {
		return protocol.SessionSnapshotResponse{}, nil, err
	}

	b.wsMu.Lock()
	b.subSeq++
	id := b.subSeq
	if b.subs[remoteSessionID] == nil {
		b.subs[remoteSessionID] = make(map[uint64]func(protocol.ServerEvent))
	}
	firstSub := len(b.subs[remoteSessionID]) == 0
	b.subs[remoteSessionID][id] = fn
	b.wsMu.Unlock()

	if firstSub {
		total := snap.TotalMessages
		_ = b.writeWS(protocol.ClientFrame{
			Type:               "subscribe",
			SessionID:          remoteSessionID,
			SkipSnapshot:       true,
			KnownTotalMessages: &total,
		})
	}

	unsub := func() {
		b.wsMu.Lock()
		if m := b.subs[remoteSessionID]; m != nil {
			delete(m, id)
			if len(m) == 0 {
				delete(b.subs, remoteSessionID)
				b.wsMu.Unlock()
				_ = b.writeWS(protocol.ClientFrame{Type: "unsubscribe", SessionID: remoteSessionID})
				return
			}
		}
		b.wsMu.Unlock()
	}
	return snap, unsub, nil
}

func (b *WSLBackend) SendCommand(ctx context.Context, frame protocol.ClientFrame) error {
	if err := b.ensureWS(ctx); err != nil {
		return err
	}
	return b.writeWS(frame)
}

func (b *WSLBackend) Close() {
	b.stateMu.Lock()
	b.closed = true
	b.stateMu.Unlock()

	b.wsMu.Lock()
	if b.wsStop != nil {
		close(b.wsStop)
		b.wsStop = nil
	}
	if b.wsConn != nil {
		_ = b.wsConn.Close()
		b.wsConn = nil
	}
	b.subs = make(map[string]map[uint64]func(protocol.ServerEvent))
	b.wsMu.Unlock()
}
