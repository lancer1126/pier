package manager

import (
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"pier/internal/protocol"
)

var ignoredDirs = map[string]struct{}{
	".git":          {},
	"node_modules":  {},
	"dist":          {},
	"build":         {},
	"vendor":        {},
	".next":         {},
	".venv":         {},
	"__pycache__":   {},
	".cache":        {},
	".ruff_cache":   {},
	".pytest_cache": {},
	".mypy_cache":   {},
	".tox":          {},
	".turbo":        {},
	"target":        {},
}

// ListDirs lists subdirectories of dirPath (defaulting to $HOME), marking git repos.
func ListDirs(dirPath string) (protocol.ListDirsResponse, error) {
	p := strings.TrimSpace(dirPath)
	if isPlatformSpecialRoot(p) {
		return listWindowsDrives(), nil
	}
	if p == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return protocol.ListDirsResponse{}, err
		}
		p = home
	}
	abs, err := filepath.Abs(p)
	if err != nil {
		return protocol.ListDirsResponse{}, err
	}
	st, err := os.Stat(abs)
	if err != nil {
		return protocol.ListDirsResponse{}, err
	}
	if !st.IsDir() {
		return protocol.ListDirsResponse{}, errors.New("path is not a directory")
	}

	rawEntries, err := os.ReadDir(abs)
	if err != nil {
		return protocol.ListDirsResponse{}, err
	}

	entries := make([]protocol.DirEntry, 0, len(rawEntries))
	for _, de := range rawEntries {
		if !de.IsDir() {
			continue
		}
		name := de.Name()
		if strings.HasPrefix(name, ".") {
			continue
		}
		full := filepath.Join(abs, name)
		_, gitErr := os.Stat(filepath.Join(full, ".git"))
		entries = append(entries, protocol.DirEntry{
			Name:  name,
			Path:  full,
			IsGit: gitErr == nil,
		})
	}
	sort.Slice(entries, func(i, j int) bool {
		return strings.ToLower(entries[i].Name) < strings.ToLower(entries[j].Name)
	})

	parent := platformParentForRoot(abs)
	return protocol.ListDirsResponse{
		Path:    abs,
		Parent:  parent,
		Entries: entries,
	}, nil
}

// SearchFiles searches relative file paths inside cwd while skipping common heavy directories.
func SearchFiles(cwd, query string, limit int) ([]string, error) {
	if strings.TrimSpace(cwd) == "" {
		return nil, errors.New("cwd is required")
	}
	if limit <= 0 {
		limit = 30
	}
	if limit > 200 {
		limit = 200
	}
	absCwd, err := filepath.Abs(cwd)
	if err != nil {
		return nil, err
	}
	st, err := os.Stat(absCwd)
	if err != nil || !st.IsDir() {
		return nil, errors.New("invalid workspace directory")
	}

	q := strings.ToLower(strings.TrimSpace(query))
	const maxVisited = 8000
	visited := 0

	type scored struct {
		rel   string
		score int
	}
	var matches []scored

	stopErr := errors.New("scan cap reached")
	_ = filepath.WalkDir(absCwd, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		if p == absCwd {
			return nil
		}
		name := d.Name()
		if d.IsDir() {
			if _, skip := ignoredDirs[name]; skip {
				return filepath.SkipDir
			}
			return nil
		}
		visited++
		if visited > maxVisited {
			return stopErr
		}
		rel, err := filepath.Rel(absCwd, p)
		if err != nil {
			return nil
		}
		rel = filepath.ToSlash(rel)
		if strings.HasPrefix(rel, "..") {
			return nil
		}
		if q == "" {
			matches = append(matches, scored{rel: rel, score: 0})
			if len(matches) >= limit {
				return stopErr
			}
			return nil
		}
		if sc, ok := fuzzyScore(strings.ToLower(rel), q); ok {
			matches = append(matches, scored{rel: rel, score: sc})
		}
		return nil
	})

	sort.Slice(matches, func(i, j int) bool {
		if matches[i].score != matches[j].score {
			return matches[i].score < matches[j].score
		}
		if len(matches[i].rel) != len(matches[j].rel) {
			return len(matches[i].rel) < len(matches[j].rel)
		}
		return matches[i].rel < matches[j].rel
	})

	if len(matches) > limit {
		matches = matches[:limit]
	}
	out := make([]string, len(matches))
	for i, m := range matches {
		out[i] = m.rel
	}
	return out, nil
}

// fuzzyScore prefers exact basename/prefix/substring matches, then subsequence matches.
// Lower score is better.
func fuzzyScore(target, query string) (int, bool) {
	base := filepath.Base(target)
	if strings.HasPrefix(base, query) {
		return 1, true
	}
	if idx := strings.Index(base, query); idx >= 0 {
		return 10 + idx, true
	}
	if idx := strings.Index(target, query); idx >= 0 {
		return 100 + idx, true
	}
	// Subsequence match
	qi := 0
	for ti := 0; ti < len(target) && qi < len(query); ti++ {
		if target[ti] == query[qi] {
			qi++
		}
	}
	if qi == len(query) {
		return 1000 + len(target), true
	}
	return 0, false
}
