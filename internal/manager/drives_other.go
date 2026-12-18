//go:build !windows

package manager

import (
	"path/filepath"

	"pier/internal/protocol"
)

func listWindowsDrives() protocol.ListDirsResponse {
	return protocol.ListDirsResponse{}
}

func isPlatformSpecialRoot(_ string) bool {
	return false
}

func platformParentForRoot(abs string) string {
	parent := filepath.Dir(abs)
	if parent == abs {
		return ""
	}
	return parent
}
