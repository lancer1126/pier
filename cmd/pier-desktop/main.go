package main

import (
	"context"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"time"

	"github.com/egoist/mygo"

	"pier/internal/hub"
	"pier/internal/manager"
	"pier/internal/protocol"
	"pier/internal/provider/pi"
	"pier/internal/server"
)

const version = "0.3.0"

func main() {
	defaultAddr := os.Getenv("PIER_ADDR")
	if defaultAddr == "" {
		defaultAddr = "127.0.0.1:19520"
	}

	addr := flag.String("addr", defaultAddr, "local Hub listen address")
	idleTimeout := flag.Duration("idle-timeout", 15*time.Minute, "idle session recycle timeout")
	piCmd := flag.String("pi-cmd", "", "override local host pi CLI executable path")
	devProxy := flag.String("dev-proxy", "", "reverse proxy frontend requests to dev server (e.g. http://127.0.0.1:5173)")
	flag.Parse()

	if closeLog := setupDesktopLog(); closeLog != nil {
		defer closeLog()
	}

	targetURL, cleanup, err := startOrAttachHub(*addr, *idleTimeout, *piCmd, *devProxy)
	if err != nil {
		log.Fatalf("start pier hub: %v", err)
	}
	defer cleanup()

	mygo.BindWindowControls()

	mygo.App.WhenReady(func() {
		win := mygo.NewWindow(mygo.WindowOptions{
			Title:             "pier",
			Width:             1280,
			Height:            840,
			MinWidth:          800,
			MinHeight:         560,
			URL:               targetURL,
			StateKey:          "pier-main",
			TitleBarStyle:     mygo.TitleBarHidden,
			HideWindowButtons: true,
			TitleBarHeight:    42,
			BackgroundColor:   "light-dark(#f7f7f8, #141518)",
			Page: mygo.PageOptions{
				TrustedOrigins: []string{targetURL},
			},
		})
		if win != nil {
			if pg := win.Page(); pg != nil {
				pg.OnDidFailLoad(func(e *mygo.LoadError) {
					log.Printf("webview load failed: url=%s code=%d err=%s", e.URL, e.Code, e.Description)
				})
			}
		}
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func setupDesktopLog() func() {
	dir, err := os.UserCacheDir()
	if err != nil || dir == "" {
		return nil
	}
	logDir := filepath.Join(dir, "pier")
	if err := os.MkdirAll(logDir, 0o755); err != nil {
		return nil
	}
	f, err := os.OpenFile(filepath.Join(logDir, "pier.log"), os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o644)
	if err != nil {
		return nil
	}
	log.SetOutput(f)
	log.Printf("=== pier %s starting (%s/%s) ===", version, runtime.GOOS, runtime.GOARCH)
	return func() { _ = f.Close() }
}

func startOrAttachHub(addr string, idleTimeout time.Duration, piCmd, devProxy string) (string, func(), error) {
	baseURL := "http://" + addr
	if isHealthy(baseURL) {
		return baseURL, func() {}, nil
	}

	token, err := server.LoadOrCreateToken("")
	if err != nil {
		return "", nil, fmt.Errorf("load auth token: %w", err)
	}

	localPi := pi.NewProvider(pi.Config{Command: piCmd})
	localMgr := manager.New(manager.Config{
		DefaultProvider: pi.ProviderName,
		IdleTimeout:     idleTimeout,
	}, localPi)

	var remotes []hub.RemoteBackend
	if runtime.GOOS == "windows" {
		pierdGZ := loadEmbeddedPierdGZ()
		distros := hub.DiscoverWSLDistros(context.Background())
		for _, distro := range distros {
			remotes = append(remotes, hub.NewWSLBackend(hub.WSLBackendConfig{
				Distro:  distro,
				PierdGZ: pierdGZ,
			}))
		}
	}

	h := hub.New(localMgr, remotes...)
	srv, err := server.NewWithHub(server.Config{
		Version:     version,
		Distro:      os.Getenv("WSL_DISTRO_NAME"),
		Token:       token,
		DevProxyURL: devProxy,
	}, h)
	if err != nil {
		h.Shutdown()
		return "", nil, fmt.Errorf("init hub server: %w", err)
	}

	ln, err := net.Listen("tcp", addr)
	if err != nil {
		// Fallback to an ephemeral localhost port if default port is taken by another service.
		ln, err = net.Listen("tcp", "127.0.0.1:0")
		if err != nil {
			h.Shutdown()
			return "", nil, fmt.Errorf("listen localhost: %w", err)
		}
	}

	httpServer := &http.Server{
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
	}

	go func() {
		if serr := httpServer.Serve(ln); serr != nil && serr != http.ErrServerClosed {
			log.Printf("pier hub server stopped: %v", serr)
		}
	}()

	// Non-blocking warmup of the primary WSL distro so the window opens instantaneously.
	warmupCtx, warmupCancel := context.WithTimeout(context.Background(), 20*time.Second)
	h.WarmupDefaultRemote(warmupCtx)

	actualURL := "http://" + ln.Addr().String()
	cleanup := func() {
		warmupCancel()
		ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
		defer cancel()
		_ = httpServer.Shutdown(ctx)
		h.Shutdown()
	}
	return actualURL, cleanup, nil
}

func isHealthy(baseURL string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, strings.TrimRight(baseURL, "/")+"/health", nil)
	if err != nil {
		return false
	}
	resp, err := (&http.Client{Timeout: 600 * time.Millisecond}).Do(req)
	if err != nil {
		return false
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return false
	}
	var hr protocol.HealthResponse
	return json.NewDecoder(resp.Body).Decode(&hr) == nil && hr.OK
}
