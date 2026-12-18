package pi

import (
	"bytes"
	"encoding/json"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"pier/internal/protocol"
)

const (
	headScanBytes        = 64 * 1024
	extendedHeadScanSize = 1024 * 1024
	tailScanBytes        = 256 * 1024
	fullScanLineLimit    = 2000
	defaultHistoryLimit  = 100
	maxCandidateFiles    = 500
)

// ScannerConfig allows overriding environment and paths (primarily for tests).
type ScannerConfig struct {
	SessionDir string
	HomeDir    string
	Env        func(string) string
}

type rankedFile struct {
	path  string
	mtime time.Time
}

type sessionHeader struct {
	id        string
	cwd       string
	createdAt time.Time
}

type headInfo struct {
	title            string
	firstUserMessage string
	model            string
	thinkingLevel    string
}

type tailInfo struct {
	title           string
	lastActivityAt  time.Time
	lastUserMessage string
	model           string
	thinkingLevel   string
}

// ResolveSessionsDir resolves Pi's sessions root respecting env vars and settings.json.
func ResolveSessionsDir(cwd string, cfg ScannerConfig) string {
	getenv := cfg.Env
	if getenv == nil {
		getenv = os.Getenv
	}
	home := cfg.HomeDir
	if home == "" {
		home, _ = os.UserHomeDir()
	}

	if s := strings.TrimSpace(cfg.SessionDir); s != "" {
		return resolveConfigPath(s, cwd, home)
	}

	if s := strings.TrimSpace(getenv("PI_CODING_AGENT_SESSION_DIR")); s != "" {
		return resolveConfigPath(s, cwd, home)
	}

	agentDir := filepath.Join(home, ".pi", "agent")
	if s := strings.TrimSpace(getenv("PI_CODING_AGENT_DIR")); s != "" {
		agentDir = resolveConfigPath(s, cwd, home)
	}

	// Project .pi/settings.json takes precedence over <agentDir>/settings.json.
	if cwd != "" {
		if s := readSessionDirSetting(filepath.Join(cwd, ".pi", "settings.json")); s != "" {
			return resolveConfigPath(s, cwd, home)
		}
	}
	if s := readSessionDirSetting(filepath.Join(agentDir, "settings.json")); s != "" {
		return resolveConfigPath(s, cwd, home)
	}

	return filepath.Join(agentDir, "sessions")
}

func readSessionDirSetting(path string) string {
	data, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	var obj map[string]any
	if err := json.Unmarshal(data, &obj); err != nil {
		return ""
	}
	if v, ok := obj["sessionDir"].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func resolveConfigPath(val, baseDir, home string) string {
	if val == "~" {
		return home
	}
	if strings.HasPrefix(val, "~/") {
		return filepath.Join(home, val[2:])
	}
	if filepath.IsAbs(val) {
		return filepath.Clean(val)
	}
	if baseDir == "" {
		baseDir, _ = os.Getwd()
	}
	return filepath.Clean(filepath.Join(baseDir, val))
}

// ScanHistorySessions lists persisted Pi sessions directly from disk using head+tail windowing.
func ScanHistorySessions(cwdFilter string, limit int, cfg ScannerConfig) ([]protocol.HistorySessionSummary, error) {
	if limit <= 0 {
		limit = defaultHistoryLimit
	}
	root := ResolveSessionsDir(cwdFilter, cfg)
	files := walkJSONLFiles(root)
	if len(files) == 0 {
		return []protocol.HistorySessionSummary{}, nil
	}

	ranked := make([]rankedFile, 0, len(files))
	for _, f := range files {
		st, err := os.Stat(f)
		if err != nil || st.IsDir() {
			continue
		}
		ranked = append(ranked, rankedFile{path: f, mtime: st.ModTime()})
	}
	sort.Slice(ranked, func(i, j int) bool {
		return ranked[i].mtime.After(ranked[j].mtime)
	})

	normFilter := ""
	if strings.TrimSpace(cwdFilter) != "" {
		normFilter = normalizePath(cwdFilter)
	}

	candidates := ranked
	if normFilter == "" && len(candidates) > maxCandidateFiles {
		candidates = candidates[:maxCandidateFiles]
	}

	out := make([]protocol.HistorySessionSummary, 0, min(limit, len(candidates)))
	for _, rf := range candidates {
		summary, ok := scanSingleSession(rf.path, rf.mtime, normFilter)
		if !ok {
			continue
		}
		out = append(out, summary)
		if len(out) >= limit {
			break
		}
	}

	sort.Slice(out, func(i, j int) bool {
		return out[i].LastActivityAt > out[j].LastActivityAt
	})
	return out, nil
}

func walkJSONLFiles(root string) []string {
	var files []string
	_ = filepath.WalkDir(root, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if !d.IsDir() && strings.HasSuffix(d.Name(), ".jsonl") {
			files = append(files, p)
		}
		return nil
	})
	return files
}

func scanSingleSession(filePath string, mtime time.Time, normFilter string) (protocol.HistorySessionSummary, bool) {
	headBytes, err := readHead(filePath, headScanBytes)
	if err != nil || len(headBytes) == 0 {
		return protocol.HistorySessionSummary{}, false
	}

	firstNL := bytes.IndexByte(headBytes, '\n')
	var firstLine []byte
	if firstNL >= 0 {
		firstLine = headBytes[:firstNL]
	} else {
		firstLine = headBytes
	}
	hdr, ok := parseHeader(firstLine)
	if !ok {
		return protocol.HistorySessionSummary{}, false
	}
	if normFilter != "" && normalizePath(hdr.cwd) != normFilter {
		return protocol.HistorySessionSummary{}, false
	}

	hInfo := parseHeadChunk(headBytes)
	if hInfo.firstUserMessage == "" && len(headBytes) >= headScanBytes {
		if extHead, err := readHead(filePath, extendedHeadScanSize); err == nil && len(extHead) > len(headBytes) {
			hInfo = parseHeadChunk(extHead)
		}
	}

	tBytes, _ := readTail(filePath, tailScanBytes)
	tInfo := parseTailChunk(tBytes)

	title := firstNonEmpty(tInfo.title, hInfo.title, truncatePreview(hInfo.firstUserMessage, 80))
	if title == "" {
		title = filepath.Base(hdr.cwd)
	}
	model := firstNonEmpty(tInfo.model, hInfo.model)
	thinking := firstNonEmpty(tInfo.thinkingLevel, hInfo.thinkingLevel)

	lastAt := tInfo.lastActivityAt
	if lastAt.IsZero() {
		lastAt = mtime
	}
	if lastAt.IsZero() {
		lastAt = hdr.createdAt
	}

	lastPreview := truncatePreview(firstNonEmpty(tInfo.lastUserMessage, hInfo.firstUserMessage), 160)
	firstPreview := truncatePreview(hInfo.firstUserMessage, 160)

	return protocol.HistorySessionSummary{
		ID:                 hdr.id,
		Provider:           ProviderName,
		SessionFile:        filePath,
		Cwd:                hdr.cwd,
		Title:              title,
		FirstPromptPreview: firstPreview,
		LastPromptPreview:  lastPreview,
		Model:              model,
		ThinkingLevel:      thinking,
		LastActivityAt:     lastAt.UTC().Format(time.RFC3339),
	}, true
}

func readHead(path string, maxBytes int) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	buf := make([]byte, maxBytes)
	n, err := io.ReadFull(f, buf)
	if err != nil && err != io.EOF && err != io.ErrUnexpectedEOF {
		return nil, err
	}
	return buf[:n], nil
}

func readTail(path string, maxBytes int64) ([]byte, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	st, err := f.Stat()
	if err != nil {
		return nil, err
	}
	start := st.Size() - maxBytes
	if start < 0 {
		start = 0
	}
	size := st.Size() - start
	if size <= 0 {
		return nil, nil
	}
	buf := make([]byte, size)
	n, err := f.ReadAt(buf, start)
	if err != nil && err != io.EOF {
		return nil, err
	}
	return buf[:n], nil
}

func parseHeader(line []byte) (sessionHeader, bool) {
	rec := parseJSONMap(line)
	if rec == nil || stringField(rec, "type") != "session" {
		return sessionHeader{}, false
	}
	id := stringField(rec, "id")
	cwd := stringField(rec, "cwd")
	if id == "" || cwd == "" {
		return sessionHeader{}, false
	}
	return sessionHeader{
		id:        id,
		cwd:       cwd,
		createdAt: parseTimestamp(rec["timestamp"]),
	}, true
}

func parseHeadChunk(chunk []byte) headInfo {
	var info headInfo
	lines := bytes.Split(chunk, []byte{'\n'})
	for i, raw := range lines {
		rec := parseJSONMap(raw)
		if rec == nil {
			continue
		}
		if stringField(rec, "type") == "session_info" {
			if name := stringField(rec, "name"); name != "" {
				info.title = name
			}
		}
		if m := extractModel(rec); m != "" {
			info.model = m
		}
		if tl := extractThinkingLevel(rec); tl != "" {
			info.thinkingLevel = tl
		}
		if info.firstUserMessage == "" && stringField(rec, "type") == "message" {
			if msg, ok := rec["message"].(map[string]any); ok && stringField(msg, "role") == "user" {
				info.firstUserMessage = extractMessageText(msg["content"])
			}
		}
		if info.title != "" && info.firstUserMessage != "" && info.model != "" && info.thinkingLevel != "" {
			break
		}
		if i+1 >= fullScanLineLimit && info.firstUserMessage != "" {
			break
		}
	}
	return info
}

func parseTailChunk(chunk []byte) tailInfo {
	var info tailInfo
	var fallbackTS time.Time
	lines := bytes.Split(chunk, []byte{'\n'})
	for i := len(lines) - 1; i >= 0; i-- {
		rec := parseJSONMap(lines[i])
		if rec == nil {
			continue
		}
		if info.title == "" && stringField(rec, "type") == "session_info" {
			info.title = stringField(rec, "name")
		}
		if info.model == "" {
			info.model = extractModel(rec)
		}
		if info.thinkingLevel == "" {
			info.thinkingLevel = extractThinkingLevel(rec)
		}
		ts := parseTimestamp(rec["timestamp"])
		if fallbackTS.IsZero() && !ts.IsZero() {
			fallbackTS = ts
		}
		if stringField(rec, "type") != "message" {
			continue
		}
		if info.lastActivityAt.IsZero() && !ts.IsZero() {
			info.lastActivityAt = ts
		}
		if info.lastUserMessage == "" {
			if msg, ok := rec["message"].(map[string]any); ok && stringField(msg, "role") == "user" {
				info.lastUserMessage = extractMessageText(msg["content"])
			}
		}
	}
	if info.lastActivityAt.IsZero() {
		info.lastActivityAt = fallbackTS
	}
	return info
}

func extractModel(rec map[string]any) string {
	switch stringField(rec, "type") {
	case "model_change":
		return combineModel(stringField(rec, "provider"), stringField(rec, "modelId"))
	case "message":
		if msg, ok := rec["message"].(map[string]any); ok {
			return combineModel(stringField(msg, "provider"), stringField(msg, "model"))
		}
	}
	return ""
}

func extractThinkingLevel(rec map[string]any) string {
	if stringField(rec, "type") == "thinking_level_change" {
		return stringField(rec, "thinkingLevel")
	}
	return ""
}

func combineModel(provider, modelID string) string {
	if provider == "" || modelID == "" {
		return ""
	}
	return provider + "/" + modelID
}

func extractMessageText(content any) string {
	switch v := content.(type) {
	case string:
		return strings.TrimSpace(v)
	case []any:
		var parts []string
		for _, item := range v {
			m, ok := item.(map[string]any)
			if !ok {
				continue
			}
			if stringField(m, "type") == "text" {
				if txt, ok := m["text"].(string); ok && strings.TrimSpace(txt) != "" {
					parts = append(parts, txt)
				}
			}
		}
		return strings.TrimSpace(strings.Join(parts, "\n\n"))
	}
	return ""
}

func parseJSONMap(line []byte) map[string]any {
	trimmed := bytes.TrimSpace(line)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return nil
	}
	var m map[string]any
	if err := json.Unmarshal(trimmed, &m); err != nil {
		return nil
	}
	return m
}

func stringField(m map[string]any, key string) string {
	if v, ok := m[key].(string); ok {
		return strings.TrimSpace(v)
	}
	return ""
}

func parseTimestamp(v any) time.Time {
	switch t := v.(type) {
	case string:
		if parsed, err := time.Parse(time.RFC3339Nano, t); err == nil {
			return parsed
		}
		if parsed, err := time.Parse(time.RFC3339, t); err == nil {
			return parsed
		}
	case float64:
		if t > 1e12 {
			return time.UnixMilli(int64(t))
		}
		if t > 0 {
			return time.Unix(int64(t), 0)
		}
	}
	return time.Time{}
}

func truncatePreview(s string, maxRunes int) string {
	s = strings.Join(strings.Fields(s), " ")
	if s == "" {
		return ""
	}
	runes := []rune(s)
	if len(runes) <= maxRunes {
		return s
	}
	return string(runes[:maxRunes])
}

func firstNonEmpty(vals ...string) string {
	for _, v := range vals {
		if strings.TrimSpace(v) != "" {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func normalizePath(p string) string {
	cleaned := filepath.Clean(p)
	if resolved, err := filepath.EvalSymlinks(cleaned); err == nil {
		return resolved
	}
	return cleaned
}
