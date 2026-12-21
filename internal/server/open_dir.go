package server

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"

	"pier/internal/hub"
)

type openDirRequest struct {
	EnvID string `json:"envId,omitempty"`
	Path  string `json:"path"`
}

func (s *Server) handleOpenDir(w http.ResponseWriter, r *http.Request) {
	var req openDirRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		writeError(w, http.StatusBadRequest, "invalid json body")
		return
	}
	if strings.TrimSpace(req.Path) == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}
	if err := openDirectoryInOS(req.EnvID, req.Path); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func openDirectoryInOS(envID, rawPath string) error {
	resolvedEnv, resolvedPath := hub.ResolveTarget(envID, strings.TrimSpace(rawPath))
	if resolvedPath == "" {
		return errors.New("path is required")
	}

	switch runtime.GOOS {
	case "windows":
		target := resolvedPath
		if distro, isWSL := hub.ParseWSLEnvID(resolvedEnv); isWSL {
			rel := strings.TrimPrefix(strings.ReplaceAll(resolvedPath, "/", `\`), `\`)
			if rel == "" {
				target = `\\wsl.localhost\` + distro
			} else {
				target = `\\wsl.localhost\` + distro + `\` + rel
			}
		} else {
			target = filepath.Clean(resolvedPath)
			if st, err := os.Stat(target); err != nil {
				return fmt.Errorf("目录不存在或无法访问: %w", err)
			} else if !st.IsDir() {
				target = filepath.Dir(target)
			}
		}
		return exec.Command("explorer.exe", target).Start()

	case "darwin":
		cleanPath := filepath.Clean(resolvedPath)
		if st, err := os.Stat(cleanPath); err != nil {
			return fmt.Errorf("目录不存在或无法访问: %w", err)
		} else if !st.IsDir() {
			cleanPath = filepath.Dir(cleanPath)
		}
		return exec.Command("open", cleanPath).Start()

	default:
		cleanPath := filepath.Clean(resolvedPath)
		if st, err := os.Stat(cleanPath); err != nil {
			return fmt.Errorf("目录不存在或无法访问: %w", err)
		} else if !st.IsDir() {
			cleanPath = filepath.Dir(cleanPath)
		}
		if os.Getenv("WSL_DISTRO_NAME") != "" {
			if exp, err := exec.LookPath("explorer.exe"); err == nil {
				if out, werr := exec.Command("wslpath", "-w", cleanPath).Output(); werr == nil {
					winPath := strings.TrimSpace(string(out))
					if winPath != "" {
						return exec.Command(exp, winPath).Start()
					}
				}
			}
		}
		return exec.Command("xdg-open", cleanPath).Start()
	}
}
