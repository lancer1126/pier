package main

import (
	"testing"
	"time"
)

func TestStartOrAttachHubSelfContained(t *testing.T) {
	url, cleanup, err := startOrAttachHub("127.0.0.1:0", 5*time.Minute, "", "")
	if err != nil {
		t.Fatalf("startOrAttachHub failed: %v", err)
	}
	defer cleanup()

	if !isHealthy(url) {
		t.Fatalf("expected embedded hub at %s to be healthy", url)
	}
}
