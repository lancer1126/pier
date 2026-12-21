package pi

import (
	"bytes"
	"context"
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
	defaultSearchLimit   = 30
	maxSearchLimit       = 100
	defaultPerProject    = 5
	maxCandidateFiles    = 500
	headerProbeBytes     = 4 * 1024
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
	page, err := ScanHistorySessionsPage(cwdFilter, 0, limit, cfg)
	if err != nil {
		return nil, err
	}
	return page.Sessions, nil
}

// ScanHistorySessionsPage lists persisted Pi sessions with offset/limit pagination and total count.
func ScanHistorySessionsPage(cwdFilter string, offset, limit int, cfg ScannerConfig) (protocol.HistoryListResponse, error) {
	if offset < 0 {
		offset = 0
	}
	if limit <= 0 {
		limit = defaultHistoryLimit
	}
	root := ResolveSessionsDir(cwdFilter, cfg)

	normFilter := ""
	if strings.TrimSpace(cwdFilter) != "" {
		normFilter = normalizePath(cwdFilter)
	}

	var files []string
	directDirMatch := false
	if normFilter != "" {
		if dir := matchEncodedProjectDir(root, cwdFilter); dir != "" {
			files = walkJSONLFiles(dir)
			if len(files) > 0 {
				directDirMatch = true
			}
		}
	}
	if len(files) == 0 {
		files = walkJSONLFiles(root)
	}
	if len(files) == 0 {
		return protocol.HistoryListResponse{
			Sessions: []protocol.HistorySessionSummary{},
		}, nil
	}

	ranked := rankFilesByMtime(files)
	candidates := ranked
	if normFilter == "" && offset == 0 && len(candidates) > maxCandidateFiles {
		candidates = candidates[:maxCandidateFiles]
	}

	out := make([]protocol.HistorySessionSummary, 0, min(limit, len(candidates)))
	matched := 0
	for idx, rf := range candidates {
		if matched < offset {
			if matchesSessionCwd(rf.path, normFilter) {
				matched++
			}
			continue
		}
		if len(out) < limit {
			summary, ok := scanSingleSession(rf.path, rf.mtime, normFilter)
			if !ok {
				continue
			}
			out = append(out, summary)
			matched++
			if len(out) >= limit && directDirMatch {
				// Remaining files in this project's dedicated directory belong to the same project.
				remaining := len(candidates) - idx - 1
				total := matched + remaining
				return protocol.HistoryListResponse{
					Sessions: out,
					Total:    total,
					HasMore:  offset+len(out) < total,
				}, nil
			}
			continue
		}
		// Already collected `limit` items; count remaining matching entries via lightweight header probe.
		if matchesSessionCwd(rf.path, normFilter) {
			matched++
		}
	}

	sort.Slice(out, func(i, j int) bool {
		return out[i].LastActivityAt > out[j].LastActivityAt
	})
	return protocol.HistoryListResponse{
		Sessions: out,
		Total:    matched,
		HasMore:  offset+len(out) < matched,
	}, nil
}

// ScanHistoryGroups lists persisted Pi sessions grouped by workspace directory,
// scanning at most perProjectLimit sessions per project while counting the true total per project.
func ScanHistoryGroups(perProjectLimit int, cfg ScannerConfig) ([]protocol.HistoryProjectGroup, error) {
	if perProjectLimit <= 0 {
		perProjectLimit = defaultPerProject
	}
	root := ResolveSessionsDir("", cfg)
	entries, err := os.ReadDir(root)
	if err != nil || len(entries) == 0 {
		return []protocol.HistoryProjectGroup{}, nil
	}

	type groupAccum struct {
		cwd        string
		sessions   []protocol.HistorySessionSummary
		seenFiles  map[string]struct{}
		totalCount int
	}

	byNormCwd := make(map[string]*groupAccum)
	getOrCreate := func(cwd string) *groupAccum {
		norm := normalizePath(cwd)
		acc, ok := byNormCwd[norm]
		if !ok {
			acc = &groupAccum{
				cwd:       cwd,
				seenFiles: make(map[string]struct{}),
			}
			byNormCwd[norm] = acc
		}
		return acc
	}

	var looseFiles []string
	for _, entry := range entries {
		full := filepath.Join(root, entry.Name())
		if !entry.IsDir() {
			if strings.HasSuffix(entry.Name(), ".jsonl") {
				looseFiles = append(looseFiles, full)
			}
			continue
		}

		dirFiles := walkJSONLFiles(full)
		if len(dirFiles) == 0 {
			continue
		}
		ranked := rankFilesByMtime(dirFiles)

		var primaryCwd string
		collected := 0
		scannedIdx := 0
		for i, rf := range ranked {
			scannedIdx = i + 1
			summary, ok := scanSingleSession(rf.path, rf.mtime, "")
			if !ok {
				continue
			}
			if primaryCwd == "" {
				primaryCwd = summary.Cwd
			}
			acc := getOrCreate(summary.Cwd)
			if _, dup := acc.seenFiles[summary.SessionFile]; dup {
				continue
			}
			acc.seenFiles[summary.SessionFile] = struct{}{}
			acc.sessions = append(acc.sessions, summary)
			acc.totalCount++
			collected++
			if collected >= perProjectLimit {
				break
			}
		}
		if primaryCwd != "" && scannedIdx < len(ranked) {
			remaining := len(ranked) - scannedIdx
			getOrCreate(primaryCwd).totalCount += remaining
		}
	}

	if len(looseFiles) > 0 {
		for _, rf := range rankFilesByMtime(looseFiles) {
			summary, ok := scanSingleSession(rf.path, rf.mtime, "")
			if !ok {
				continue
			}
			acc := getOrCreate(summary.Cwd)
			if _, dup := acc.seenFiles[summary.SessionFile]; dup {
				continue
			}
			acc.seenFiles[summary.SessionFile] = struct{}{}
			acc.sessions = append(acc.sessions, summary)
			acc.totalCount++
		}
	}

	groups := make([]protocol.HistoryProjectGroup, 0, len(byNormCwd))
	for _, acc := range byNormCwd {
		if len(acc.sessions) == 0 {
			continue
		}
		sort.Slice(acc.sessions, func(i, j int) bool {
			return acc.sessions[i].LastActivityAt > acc.sessions[j].LastActivityAt
		})
		if len(acc.sessions) > perProjectLimit {
			acc.sessions = acc.sessions[:perProjectLimit]
		}
		groups = append(groups, protocol.HistoryProjectGroup{
			Cwd:            acc.cwd,
			Sessions:       acc.sessions,
			TotalCount:     acc.totalCount,
			HasMore:        acc.totalCount > len(acc.sessions),
			LastActivityAt: acc.sessions[0].LastActivityAt,
		})
	}

	sort.Slice(groups, func(i, j int) bool {
		return groups[i].LastActivityAt > groups[j].LastActivityAt
	})
	return groups, nil
}

// SearchHistorySessions scans persisted Pi sessions across disk matching all space-separated
// tokens in query (case-insensitive) against title, cwd, prompt previews, and model.
func SearchHistorySessions(ctx context.Context, cwdFilter, query string, limit int, cfg ScannerConfig) ([]protocol.HistorySessionSummary, error) {
	tokens := strings.Fields(strings.ToLower(strings.TrimSpace(query)))
	if len(tokens) == 0 {
		return []protocol.HistorySessionSummary{}, nil
	}
	if limit <= 0 {
		limit = defaultSearchLimit
	}
	if limit > maxSearchLimit {
		limit = maxSearchLimit
	}

	root := ResolveSessionsDir(cwdFilter, cfg)
	normFilter := ""
	if strings.TrimSpace(cwdFilter) != "" {
		normFilter = normalizePath(cwdFilter)
	}

	var files []string
	if normFilter != "" {
		if dir := matchEncodedProjectDir(root, cwdFilter); dir != "" {
			files = walkJSONLFiles(dir)
		}
	}
	if len(files) == 0 {
		files = walkJSONLFiles(root)
	}
	if len(files) == 0 {
		return []protocol.HistorySessionSummary{}, nil
	}

	ranked := rankFilesByMtime(files)
	out := make([]protocol.HistorySessionSummary, 0, min(limit, len(ranked)))
	for _, rf := range ranked {
		if ctx != nil && ctx.Err() != nil {
			return nil, ctx.Err()
		}
		summary, ok := scanSingleSession(rf.path, rf.mtime, normFilter)
		if !ok {
			continue
		}
		if matchesSearchTokens(summary, tokens) {
			out = append(out, summary)
			if len(out) >= limit {
				break
			}
		}
	}

	sort.Slice(out, func(i, j int) bool {
		return out[i].LastActivityAt > out[j].LastActivityAt
	})
	return out, nil
}

func matchesSearchTokens(s protocol.HistorySessionSummary, tokens []string) bool {
	haystack := strings.ToLower(strings.Join([]string{
		s.Title,
		s.Cwd,
		s.FirstPromptPreview,
		s.LastPromptPreview,
		s.Model,
	}, " "))
	for _, tok := range tokens {
		if !strings.Contains(haystack, tok) {
			return false
		}
	}
	return true
}

func rankFilesByMtime(files []string) []rankedFile {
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
	return ranked
}

// matchEncodedProjectDir attempts to locate Pi's canonical per-cwd session directory
// (e.g. "/home/projects/pier" -> "<root>/--home-projects-pier--").
func matchEncodedProjectDir(root, cwd string) string {
	trimmed := strings.TrimLeft(strings.TrimSpace(cwd), `/\`)
	if trimmed == "" {
		return ""
	}
	replacer := strings.NewReplacer("/", "-", "\\", "-", ":", "-")
	dirName := "--" + replacer.Replace(trimmed) + "--"
	candidate := filepath.Join(root, dirName)
	if st, err := os.Stat(candidate); err == nil && st.IsDir() {
		return candidate
	}
	return ""
}

// matchesSessionCwd reads only the header line to verify whether a JSONL file is a valid
// session belonging to normFilter (or any valid session when normFilter is empty).
func matchesSessionCwd(filePath, normFilter string) bool {
	headBytes, err := readHead(filePath, headerProbeBytes)
	if err != nil || len(headBytes) == 0 {
		return false
	}
	firstLine := headBytes
	if nl := bytes.IndexByte(headBytes, '\n'); nl >= 0 {
		firstLine = headBytes[:nl]
	}
	hdr, ok := parseHeader(firstLine)
	if !ok {
		return false
	}
	if normFilter != "" && normalizePath(hdr.cwd) != normFilter {
		return false
	}
	return true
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
