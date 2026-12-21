# pier

专为 **[`pi`](https://github.com/badlogic/pi-mono) Coding Agent** 打造的 **Windows 11** 极简轻量桌面工作台，原生无缝连接 **Windows 宿主机** 与 **WSL（Linux）** 中本机安装的 `pi`（底层按多 Provider 抽象，便于后续扩展）。

> 拒绝 Electron —— 使用纯 Go 与系统原生 Edge WebView2，为 `pi` 提供开箱即用、低内存占用的现代化图形工作台，并将前端资源与 WSL 侧守护进程打包为单一轻量桌面应用。

---

## 核心特性

- **深度适配 `pi`（`pi --mode rpc`）**
  - 原生对接 `pi` 的 JSONL RPC 协议，支持流式输出、思考过程折叠、统一执行轨迹合并展示、代码行级 Diff 与本轮 Token 用量明细。
  - 完整承接 `pi` 的模型与思考等级切换、`/` 命令补全、手动 `/compact` 上下文压缩、扩展交互卡片（`confirm / select / input / editor`）以及图片粘贴（非视觉模型自动落盘并以路径拼入上下文）。
  - 历史会话直接读盘扫描 `pi` 的 `.jsonl` 活跃分支，不批量拉起子进程；打开已有会话时读盘秒开尾页并生成全量轮次导航圆点，后台异步拉起 `pi` 进程并无缝承接并发指令。
- **Windows + WSL 双环境无缝运行 `pi`**
  - 内置 `hub` 统一管理本机环境与自动发现的 WSL 发行版，无需手动配置端口转发或远程连接。
  - `pier.exe` 内嵌压缩后的 Linux `pierd`，访问 WSL 环境或粘贴 `\\wsl.localhost\<distro>\...` 路径时自动校验版本、静默部署升级并常驻拉起；**关闭 Win11 窗口不会中断 WSL 中正在运行的 `pi` 任务**。
- **极致轻量与克制界面**
  - 纯 Go（`CGO_ENABLED=0`）+ `egoist/mygo` 复用 Windows 11 系统 Edge WebView2，无系统边框一体化自绘标题栏。
  - 浅灰底壳 + 内嵌圆角主卡片设计，内置 **浅色 / 暗色 / 跟随系统** 三态主题，支持侧边栏项目折叠与拖拽调宽、向上滚动自动分页、底部悬浮胶囊输入框与 `@` 工作区文件模糊补全。
- **本地安全与进程治理**
  - 仅监听本地 `127.0.0.1`，所有 `/api/*` 与 `/ws` 均执行同源 `Origin` 校验与本地 Token 鉴权；支持分级超时、中断强杀进程树与空闲 `pi` 进程自动回收。

---

## 技术栈

- **后端 / 桌面壳**：Go `1.27.5`（`CGO_ENABLED=0`）+ `egoist/mygo` + Gorilla WebSocket + NSIS（Windows 安装包）
- **前端**：React 19 + Vite 6 + TypeScript + Tailwind CSS + Zustand

---

## 目录结构

```text
pier/
├── cmd/
│   ├── pierd/                # Linux / 本机后台 Daemon 入口
│   └── pier-desktop/         # Win11 无边框桌面端入口（内嵌 pierd.gz）
├── internal/
│   ├── protocol/             # 前后端与 Hub/Daemon 共用协议模型
│   ├── rpc/                  # JSONL RPC 子进程、LF 分帧、超时分级与进程树强杀
│   ├── provider/             # Provider 抽象及 pi CLI 适配（RPC、磁盘扫描、活跃分支回放）
│   ├── manager/              # 会话池、读盘秒开+异步拉起、轮次分页、空闲回收、文件检索
│   ├── hub/                  # 本机 + 多 WSL 发行版路由、静默部署升级与 UNC 路径解析
│   └── server/               # HTTP + WS 服务、鉴权、embed 前端产物与 dev-proxy
├── web/                      # React + Vite 前端工作台
├── packaging/windows/        # NSIS 安装包脚本与图标
├── docs/architecture.md      # 详细架构设计与 HTTP/WS 协议契约
└── AGENTS.md                 # 项目定位、开发规范与工程红线
```

---

## 开发与构建

### 环境要求
- **Go** `1.27.5`
- **Node.js** + **pnpm**（前端构建与开发）
- 本机或 WSL 中已安装 **`pi`** CLI
- 如需打包 Windows 安装包：WSL / Linux 环境下的 `gzip` 与 `makensis`（NSIS）

### Windows 宿主机开发

项目提供了 PowerShell 一键脚本 `scripts/dev.ps1`（与 WSL 下的 `Makefile` 对应）：

```powershell
.\scripts\dev.ps1          # 启动 pierd (:19520) + Vite (:5173) 热更新开发模式，Ctrl+C 自动退出
.\scripts\dev.ps1 test     # 运行 Go 测试 (CGO_ENABLED=0)、前端 tsc --noEmit 与 Vitest
.\scripts\dev.ps1 build    # 构建前端 -> Linux pierd -> 压缩嵌入 pierd.gz -> Windows bin/pier.exe
.\scripts\dev.ps1 clean    # 清理构建产物
```

### WSL 环境一键命令（Makefile）

```bash
make dev     # 启动 pierd (:19520) + Vite (:5173) 热更新开发模式
make test    # 运行 Go (-race / CGO_ENABLED=0)、tsc --noEmit 与 Vitest
make build   # 全量构建前端 -> Linux pierd -> 内嵌 pierd.gz -> pier.exe -> NSIS 安装包
make clean   # 清理构建产物
```

---

## 相关文档

- [架构设计与协议契约](docs/architecture.md)
- [开发指南与工程红线](AGENTS.md)
