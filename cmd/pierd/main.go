package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"pier/internal/manager"
	"pier/internal/provider/pi"
	"pier/internal/server"
)

const version = "0.3.0"

func main() {
	defaultAddr := os.Getenv("PIER_ADDR")
	if defaultAddr == "" {
		defaultAddr = "127.0.0.1:19520"
	}

	addr := flag.String("addr", defaultAddr, "HTTP/WS listen address")
	idleTimeout := flag.Duration("idle-timeout", 15*time.Minute, "idle session recycle timeout (0 disables)")
	devProxy := flag.String("dev-proxy", "", "reverse proxy non-API frontend requests to dev server (e.g. http://127.0.0.1:5173)")
	tokenFile := flag.String("token-file", "", "path to auth token file (default ~/.pier/token)")
	noAuth := flag.Bool("no-auth", false, "disable bearer/query token auth (local testing only)")
	piCmd := flag.String("pi-cmd", "", "override pi CLI executable path (default: $PI_COMMAND or 'pi')")
	buildHash := flag.String("build-hash", "", "build hash reported by /health for embedded version checks")
	showVersion := flag.Bool("version", false, "print version and exit")
	flag.Parse()

	if *showVersion {
		fmt.Printf("pierd %s\n", version)
		return
	}

	var token string
	if !*noAuth {
		var err error
		token, err = server.LoadOrCreateToken(*tokenFile)
		if err != nil {
			log.Fatalf("load auth token: %v", err)
		}
	}

	piProvider := pi.NewProvider(pi.Config{
		Command: *piCmd,
	})
	mgr := manager.New(manager.Config{
		DefaultProvider: pi.ProviderName,
		IdleTimeout:     *idleTimeout,
	}, piProvider)

	srv, err := server.New(server.Config{
		Version:     version,
		BuildHash:   *buildHash,
		Distro:      os.Getenv("WSL_DISTRO_NAME"),
		Token:       token,
		DisableAuth: *noAuth,
		DevProxyURL: *devProxy,
	}, mgr)
	if err != nil {
		log.Fatalf("init server: %v", err)
	}

	httpServer := &http.Server{
		Addr:              *addr,
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
	}

	sigCh := make(chan os.Signal, 1)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)

	go func() {
		sig := <-sigCh
		log.Printf("pierd received %s, shutting down...", sig)
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
		mgr.Shutdown()
	}()

	log.Printf("pierd %s listening on http://%s (idle-timeout=%s)", version, *addr, *idleTimeout)
	if err := httpServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
		mgr.Shutdown()
		log.Fatalf("http server error: %v", err)
	}
}
