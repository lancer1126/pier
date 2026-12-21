package server

import (
	"encoding/json"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"

	"pier/internal/protocol"
)

const (
	minSidebarWidth = 180
	maxSidebarWidth = 440
)

type preferencesStore struct {
	mu   sync.Mutex
	path string
}

func newPreferencesStore(customPath string) *preferencesStore {
	p := strings.TrimSpace(customPath)
	if p == "" {
		if home, err := os.UserHomeDir(); err == nil && home != "" {
			p = filepath.Join(home, ".pier", "preferences.json")
		}
	}
	return &preferencesStore{path: p}
}

func (ps *preferencesStore) Load() protocol.UserPreferences {
	ps.mu.Lock()
	defer ps.mu.Unlock()
	return ps.loadLocked()
}

func (ps *preferencesStore) loadLocked() protocol.UserPreferences {
	if ps.path == "" {
		return protocol.UserPreferences{}
	}
	raw, err := os.ReadFile(ps.path)
	if err != nil {
		return protocol.UserPreferences{}
	}
	var prefs protocol.UserPreferences
	if err := json.Unmarshal(raw, &prefs); err != nil {
		return protocol.UserPreferences{}
	}
	return normalizePreferences(prefs)
}

func (ps *preferencesStore) Patch(patch protocol.UserPreferencesPatch) (protocol.UserPreferences, error) {
	ps.mu.Lock()
	defer ps.mu.Unlock()

	cur := ps.loadLocked()
	if patch.Theme != nil {
		t := strings.TrimSpace(*patch.Theme)
		if t == "system" || t == "light" || t == "dark" {
			cur.Theme = t
		}
	}
	if patch.SidebarWidth != nil {
		w := *patch.SidebarWidth
		if w < minSidebarWidth {
			w = minSidebarWidth
		} else if w > maxSidebarWidth {
			w = maxSidebarWidth
		}
		cur.SidebarWidth = w
	}
	if patch.CollapsedProjects != nil {
		cur.CollapsedProjects = dedupeNonEmpty(*patch.CollapsedProjects)
	}
	cur = normalizePreferences(cur)

	if ps.path == "" {
		return cur, errors.New("preferences path unavailable")
	}
	if err := os.MkdirAll(filepath.Dir(ps.path), 0o700); err != nil {
		return cur, err
	}
	data, err := json.MarshalIndent(cur, "", "  ")
	if err != nil {
		return cur, err
	}
	data = append(data, '\n')

	tmpPath := ps.path + ".tmp"
	if err := os.WriteFile(tmpPath, data, 0o600); err != nil {
		return cur, err
	}
	if err := os.Rename(tmpPath, ps.path); err != nil {
		// Windows rename may fail if destination is locked briefly; fallback to direct write.
		_ = os.Remove(tmpPath)
		if werr := os.WriteFile(ps.path, data, 0o600); werr != nil {
			return cur, werr
		}
	}
	return cur, nil
}

func normalizePreferences(p protocol.UserPreferences) protocol.UserPreferences {
	if p.Theme != "" && p.Theme != "system" && p.Theme != "light" && p.Theme != "dark" {
		p.Theme = ""
	}
	if p.SidebarWidth != 0 {
		if p.SidebarWidth < minSidebarWidth {
			p.SidebarWidth = minSidebarWidth
		} else if p.SidebarWidth > maxSidebarWidth {
			p.SidebarWidth = maxSidebarWidth
		}
	}
	if len(p.CollapsedProjects) > 0 {
		p.CollapsedProjects = dedupeNonEmpty(p.CollapsedProjects)
	}
	return p
}

func dedupeNonEmpty(items []string) []string {
	seen := make(map[string]struct{}, len(items))
	out := make([]string, 0, len(items))
	for _, item := range items {
		k := strings.TrimSpace(item)
		if k == "" {
			continue
		}
		if _, ok := seen[k]; ok {
			continue
		}
		seen[k] = struct{}{}
		out = append(out, k)
	}
	return out
}

func (s *Server) handleGetPreferences(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.prefs.Load())
}

func (s *Server) handleUpdatePreferences(w http.ResponseWriter, r *http.Request) {
	var patch protocol.UserPreferencesPatch
	if err := json.NewDecoder(r.Body).Decode(&patch); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	updated, err := s.prefs.Patch(patch)
	if err != nil {
		writeError(w, http.StatusInternalServerError, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, updated)
}
