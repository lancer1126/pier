package main

import (
	"context"
	"flag"
	"fmt"
	"html"
	"log"
	"net/url"
	"os"
	"time"

	"github.com/egoist/mygo"
)

func main() {
	defaultURL := os.Getenv("PIER_URL")
	if defaultURL == "" {
		defaultURL = "http://127.0.0.1:19520"
	}

	daemonURL := flag.String("url", defaultURL, "WSL pierd HTTP URL")
	distro := flag.String("distro", os.Getenv("PIER_WSL_DISTRO"), "WSL distro name (empty = default distro)")
	daemonBin := flag.String("daemon-bin", os.Getenv("PIER_DAEMON_BIN"), "pierd binary path inside WSL")
	noAutoStart := flag.Bool("no-autostart", false, "do not invoke wsl.exe to start pierd automatically")
	flag.Parse()

	cfg := daemonConfig{
		URL:       *daemonURL,
		Distro:    *distro,
		DaemonBin: *daemonBin,
	}

	mygo.App.WhenReady(func() {
		targetURL := cfg.URL
		if !*noAutoStart {
			ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
			err := ensureDaemon(ctx, cfg)
			cancel()
			if err != nil {
				log.Printf("ensureDaemon error: %v", err)
				targetURL = errorDataURL(cfg.URL, err)
			}
		}

		mygo.NewWindow(mygo.WindowOptions{
			Title:     "Pier",
			Width:     1280,
			Height:    840,
			MinWidth:  800,
			MinHeight: 560,
			URL:       targetURL,
			StateKey:  "pier-main",
		})
	})

	if err := mygo.App.Run(); err != nil {
		log.Fatal(err)
	}
}

func errorDataURL(target string, err error) string {
	page := fmt.Sprintf(`<!DOCTYPE html>
<html lang="zh-CN">
<head><meta charset="UTF-8"><title>Pier — Daemon 未就绪</title></head>
<body style="margin:0;padding:40px;font-family:system-ui,-apple-system,sans-serif;background:#111214;color:#eceef2;line-height:1.6;">
  <div style="max-width:560px;margin:10vh auto;padding:24px;border-radius:12px;border:1px solid #262930;background:#1a1c20;">
    <h2 style="margin:0 0 8px;font-size:18px;">无法连接到 WSL Pier Daemon</h2>
    <p style="margin:0 0 12px;color:#8b919e;font-size:14px;">目标地址：<code>%s</code></p>
    <pre style="padding:12px;border-radius:8px;background:#0d0e11;color:#f87171;font-size:12px;white-space:pre-wrap;overflow:auto;">%s</pre>
    <p style="margin:14px 0 0;color:#8b919e;font-size:13px;">请确认已在 WSL 中安装 <code>~/.local/bin/pierd</code>，或查看 WSL 内 <code>/tmp/pierd.log</code>。</p>
    <button onclick="location.href='%s'" style="margin-top:16px;padding:8px 16px;border-radius:6px;border:none;background:#5e6ad2;color:#fff;cursor:pointer;font-size:13px;">重试连接</button>
  </div>
</body>
</html>`, html.EscapeString(target), html.EscapeString(err.Error()), html.EscapeString(target))
	return "data:text/html;charset=utf-8," + url.PathEscape(page)
}
