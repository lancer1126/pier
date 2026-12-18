package main

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCheckHealthAndWSLLaunchArgs(t *testing.T) {
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/health" {
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"ok":true,"version":"0.1.0","distro":"Ubuntu-24.04"}`))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer ts.Close()

	hr, ok := checkHealth(context.Background(), ts.URL)
	if !ok || !hr.OK || hr.Distro != "Ubuntu-24.04" {
		t.Fatalf("expected healthy response, got ok=%v hr=%+v", ok, hr)
	}

	args := buildWSLLaunchArgs(daemonConfig{
		URL:       "http://127.0.0.1:19520",
		Distro:    "Ubuntu-24.04",
		DaemonBin: "/root/.local/bin/pierd",
	})
	joined := strings.Join(args, " ")
	if !strings.Contains(joined, "-d Ubuntu-24.04") || !strings.Contains(joined, "--addr \"127.0.0.1:19520\"") {
		t.Fatalf("unexpected wsl launch args: %v", args)
	}
}
