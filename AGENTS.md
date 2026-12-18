# AGENTS.md — pier 开发指南

本文件记录 **pier** 的项目定位、核心架构、常用命令与工程红线，供后续开发与维护遵循。完整目录结构与 HTTP/WS 协议契约见 `docs/architecture.md`。

---

## 1. 项目定位与命名约定

- **定位**：运行在 **Windows 11** 桌面的极简、轻量 Coding Agent 工作台，支持无缝连接 **Windows 宿主机** 与 **WSL（Linux）** 中本机安装的命令行 Coding Agent（首发接入 `pi`，架构按多 Provider 抽象）。
- **命名**：产品名、窗口标题、安装包与安装路径统一小写 **`pier`**（如 `pier.exe`、`pier-setup-<ver>.exe`、`%LOCALAPPDATA%\Programs\pier`）。
- **克制原则**：拒绝 Electron，保持安装包与常驻内存极致轻量；界面采用仿 Antigravity 的极简浅灰底壳 + 内嵌圆角主卡片 + 无系统边框一体化自绘标题栏，不堆砌低频功能。

---

## 2. 技术栈与运行架构

- **后端 / 桌面壳**：Go `1.27.5`（纯 Go `CGO_ENABLED=0`）+ `egoist/mygo`（复用 Win11 系统 Edge WebView2，无边框 `TitleBarHidden` + `HideWindowButtons` + `BindWindowControls()`）。
- **前端**：React 19 + Vite 6 + TypeScript + Tailwind CSS + Zustand；内置浅色 / 暗色 / 跟随系统三态主题。
- **一体化单应用架构**：
  - `pier.exe` 内部集成 `internal/hub`（同时管理本机环境与自动发现的 WSL 发行版），并内嵌 gzip 压缩的 Linux `pierd.gz`。
  - 访问 WSL 环境或粘贴 `\\wsl.localhost\<distro>\...` 路径时，`WSLBackend` 自动校验 `buildHash`、静默部署/升级并拉起 WSL 侧常驻 `pierd`，通过本地 `127.0.0.1` HTTP + WebSocket 桥接；关闭 Win11 窗口不会中断 WSL 中正在运行的 Agent 任务。
  - 前端静态产物由 `internal/server` 通过 `//go:embed all:webdist` 内嵌（URL 路径统一使用 `path.Clean`，禁止 `filepath.Clean` 以防 Windows 反斜杠破坏 `embed.FS`）。

---

## 3. 常用开发与构建命令

在 WSL 环境下执行（`Makefile` 已内置 Linux `PATH`）：

- `make dev`：启动本地热更新开发模式（`pierd :19520 --dev-proxy` + Vite `:5173`，修改 `tailwind.config.js` 后需重启）。
- `make test`：运行 `go test -race ./...`、`CGO_ENABLED=0 go test ./...`、前端 `tsc --noEmit` 与 Vitest。
- `make build`：构建前端 -> Linux `bin/pierd` -> 压缩嵌入 `cmd/pier-desktop/embed/pierd.gz` -> Windows `bin/pier.exe` -> NSIS 安装包 `bin/pier-setup-0.2.0.exe`。
- `make clean`：清理 `bin/` 与临时 `pierd.gz`。

---

## 4. 工程红线与避坑清单

### 4.1 前端解耦与桌面桥接
- 业务组件只依赖 `web/src/transport/types.ts` 定义的 `AgentTransport` 接口，不直接耦合桌面私有 IPC。
- 窗口控制通过 `web/src/lib/windowBridge.ts` 薄封装 `window.mygo?.window`，浏览器开发模式下自动隐藏原生窗口按钮；MyGo 侧必须配置 `PageOptions.TrustedOrigins` 放行本地服务源。

### 4.2 Pi Provider（`pi --mode rpc`）与会话生命周期
- **严格 LF 分帧与防 OOM**：写入 `stdin` 仅追加 `\n`（禁止 `\r\n`）；读取 `stdout` 按 `\n` 切分，单行上限 `16MB`，兼容 `rpc_chunk` 分片重组（上限 `64MB`）。
- **超时分级**：控制命令（`get_state`、`get_available_models`、`set_model`、`set_thinking_level`、`get_commands`、`get_session_stats`、`steer`）`30s`；长耗时命令（`prompt`、`compact`）**无超时**；停止命令（`abort`、`clear_queue`）`5s` 超时后升级为进程组/进程树强杀（`SIGKILL`）。
- **`prompt` 排队与图片兜底**：默认附带 `streamingBehavior: "followUp"`；模型 `input` 不含 `"image"` 时将图片落盘临时目录并以 `[Image available at: <path>]` 拼入文本。
- **扩展交互白名单**：仅 `confirm / select / input / editor` 进入 `pendingExtensionUI` 交互卡片（`notify` 转 Toast，其他 fire-and-forget 方法不得阻塞空闲回收）。
- **历史读盘、秒开与分页**：
  - 列表扫描直接读盘（头 64KB / 按需扩读 1MB + 尾 256KB），绝不批量拉起 `pi`。
  - 打开已有 `.jsonl` 时通过 `provider.TranscriptReader` 直接读盘返回最近一页消息 + 全量轮次索引 `turns`，后台异步启动 `pi` 并在就绪后推送 `state_changed`；并发命令通过 `readyCh` 无缝等待就绪。
  - 向上滚动按轮次/工具边界分页拉取，WS 订阅携带 `skipSnapshot` + `knownTotalMessages` 避免重复传输且重连不丢已加载历史页。
- **WSL 后台拉起**：通过 `bash -s`（stdin 传脚本）+ `setsid` 启动 `pierd`，清理旧进程须精确锚定 `^[^ ]*pierd` 并排除 `$$/$PPID`，避免误杀拉起壳自身。

### 4.3 协议参考
- 本机 `/home/github/paseo` 保留为 Pi RPC / 磁盘回放细节的只读参考（只借鉴稳定性细节，不引入重型中继或插件体系）。
