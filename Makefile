SHELL := /bin/bash
export PATH := /root/.local/bin:/root/.nvm/versions/node/v22.23.5/bin:/usr/local/go/bin:$(PATH)

BIN_DIR := bin
EMBED_DIR := cmd/pier-desktop/embed
LDFLAGS := -s -w
VERSION := 0.2.0

.PHONY: all dev web daemon embed-daemon desktop installer build install-daemon test clean

all: build

dev:
	@echo "Starting pier dev mode: http://127.0.0.1:5173 (proxy -> pierd :19520)"
	@trap 'kill 0' INT TERM EXIT; \
	  go run ./cmd/pierd --addr 127.0.0.1:19520 --dev-proxy http://127.0.0.1:5173 & \
	  (cd web && pnpm dev) & \
	  wait

web:
	rm -rf internal/server/webdist/assets internal/server/webdist/index.html
	cd web && pnpm build

daemon:
	@mkdir -p $(BIN_DIR)
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -ldflags="$(LDFLAGS)" -o $(BIN_DIR)/pierd ./cmd/pierd

embed-daemon: daemon
	@mkdir -p $(EMBED_DIR)
	gzip -9 -n -c $(BIN_DIR)/pierd > $(EMBED_DIR)/pierd.gz
	@ls -lh $(EMBED_DIR)/pierd.gz

desktop: embed-daemon
	@mkdir -p $(BIN_DIR)
	CGO_ENABLED=0 GOOS=windows GOARCH=amd64 go build -ldflags="$(LDFLAGS) -H=windowsgui" -o $(BIN_DIR)/pier.exe ./cmd/pier-desktop
	@ls -lh $(BIN_DIR)/pier.exe

installer: desktop
	makensis -DAPP_VERSION=$(VERSION) packaging/windows/pier.nsi
	@ls -lh $(BIN_DIR)/pier-setup-$(VERSION).exe

build: web installer

install-daemon: web daemon
	install -Dm755 $(BIN_DIR)/pierd $(HOME)/.local/bin/pierd
	@echo "Installed pierd to $(HOME)/.local/bin/pierd"

test:
	go test -race ./...
	CGO_ENABLED=0 go test ./...
	@if [ -d web/node_modules ]; then cd web && pnpm exec tsc --noEmit && pnpm test -- --run; fi

clean:
	rm -rf $(BIN_DIR) $(EMBED_DIR)/pierd.gz
