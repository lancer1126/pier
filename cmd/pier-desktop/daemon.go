package main

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"os/exec"
	"strings"
	"time"

	"pier/internal/protocol"
)

type daemonConfig struct {
	URL       string
	Distro    string
	DaemonBin string
}

func checkHealth(ctx context.Context, baseURL string) (protocol.HealthResponse, bool) {
	healthURL := strings.TrimRight(baseURL, "/") + "/health"
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, healthURL, nil)
	if err != nil {
		return protocol.HealthResponse{}, false
	}
	client := &http.Client{Timeout: 800 * time.Millisecond}
	resp, err := client.Do(req)
	if err != nil {
		return protocol.HealthResponse{}, false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return protocol.HealthResponse{}, false
	}
	var hr protocol.HealthResponse
	if err := json.NewDecoder(resp.Body).Decode(&hr); err != nil || !hr.OK {
		return protocol.HealthResponse{}, false
	}
	return hr, true
}

func buildWSLLaunchArgs(cfg daemonConfig) []string {
	addr := "127.0.0.1:19520"
	if u, err := url.Parse(cfg.URL); err == nil && u.Host != "" {
		addr = u.Host
	}

	binExpr := cfg.DaemonBin
	if strings.TrimSpace(binExpr) == "" {
		binExpr = `$(command -v pierd || echo "$HOME/.local/bin/pierd")`
	}

	// Ensure Linux PATH includes ~/.local/bin and common nvm/node paths so pierd can spawn `pi`.
	shellCmd := fmt.Sprintf(
		`export PATH="$HOME/.local/bin:/usr/local/bin:$PATH"; `+
			`if [ -d "$HOME/.nvm/versions/node" ]; then `+
			`  LATEST_NODE="$(ls -1d "$HOME/.nvm/versions/node"/*/bin 2>/dev/null | sort -V | tail -n 1)"; `+
			`  [ -n "$LATEST_NODE" ] && export PATH="$LATEST_NODE:$PATH"; `+
			`fi; `+
			`BIN="%s"; `+
			`if [ ! -x "$BIN" ]; then echo "pierd not found at $BIN" >&2; exit 127; fi; `+
			`nohup "$BIN" --addr "%s" >/tmp/pierd.log 2>&1 </dev/null &`,
		binExpr, addr,
	)

	var args []string
	if strings.TrimSpace(cfg.Distro) != "" {
		args = append(args, "-d", strings.TrimSpace(cfg.Distro))
	}
	args = append(args, "--", "bash", "-lc", shellCmd)
	return args
}

func ensureDaemon(ctx context.Context, cfg daemonConfig) error {
	if _, ok := checkHealth(ctx, cfg.URL); ok {
		return nil
	}

	cmd := exec.CommandContext(ctx, "wsl.exe", buildWSLLaunchArgs(cfg)...)
	configureHiddenCmd(cmd)
	if out, err := cmd.CombinedOutput(); err != nil {
		msg := strings.TrimSpace(string(out))
		if msg != "" {
			return fmt.Errorf("launch WSL daemon failed: %w (%s)", err, msg)
		}
		return fmt.Errorf("launch WSL daemon failed: %w", err)
	}

	deadline := time.Now().Add(12 * time.Second)
	for time.Now().Before(deadline) {
		select {
		case <-ctx.Done():
			return ctx.Err()
		default:
		}
		if _, ok := checkHealth(ctx, cfg.URL); ok {
			return nil
		}
		time.Sleep(250 * time.Millisecond)
	}
	return fmt.Errorf("WSL daemon did not become healthy at %s within 12s (check /tmp/pierd.log in WSL)", cfg.URL)
}
