//go:build windows

package manager

import (
	"os"
	"path/filepath"

	"pier/internal/protocol"
)

const windowsDrivesRoot = "drives://"

func listWindowsDrives() protocol.ListDirsResponse {
	var entries []protocol.DirEntry
	for ch := 'A'; ch <= 'Z'; ch++ {
		root := string(ch) + `:\`
		if st, err := os.Stat(root); err == nil && st.IsDir() {
			entries = append(entries, protocol.DirEntry{
				Name: string(ch) + ":",
				Path: root,
			})
		}
	}
	return protocol.ListDirsResponse{
		Path:    windowsDrivesRoot,
		Parent:  "",
		Entries: entries,
	}
}

func isPlatformSpecialRoot(p string) bool {
	return p == windowsDrivesRoot || p == "/"
}

func platformParentForRoot(abs string) string {
	parent := filepath.Dir(abs)
	if parent == abs {
		return windowsDrivesRoot
	}
	return parent
}
