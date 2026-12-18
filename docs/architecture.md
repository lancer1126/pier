# pier 架构与协议契约

本文档记录 **pier** 的实际仓库结构、双环境 Hub 机制、HTTP/WebSocket 协议契约与历史分页/异步拉起机制。

---

## 1. 仓库目录结构

```text
pier/
├── AGENTS.md                           # 项目定位、常用命令与工程红线
├── Makefile                            # dev / test / build / clean 入口
├── go.mod / go.sum                     # Go 1.27.5 (CGO_ENABLED=0)
├── docs/
│   └── architecture.md                 # 本文件
├── packaging/windows/                  # NSIS 安装脚本 (pier.nsi)、图标 (pier.ico)
├── cmd/
│   ├── pierd/                          # Linux / 本机 Daemon 入口
│   └── pier-desktop/                   # Win11 MyGo 无边框桌面端入口（内嵌 embed/pierd.gz）
├── internal/
│   ├── protocol/types.go               # 前后端与 Hub/Daemon 共用协议结构体
│   ├── rpc/                            # JSONL RPC 子进程、帧解码、超时分级与进程树强杀
│   ├── provider/                       # Provider / RuntimeSession / TranscriptReader 接口
│   │   └── pi/                         # Pi CLI 适配（RPC、磁盘列表扫描、活跃分支回放）
│   ├── manager/                        # 会话池、读盘秒开+异步拉起、轮次分页、空闲回收、目录/文件检索
│   ├── hub/                            # 本机 + 多 WSL 发行版统一路由、WSL 静默部署升级与 UNC 路径适配
│   └── server/                         # HTTP + WS 服务、同源/令牌鉴权、embed webdist 与 dev-proxy
└── web/src/
    ├── types/protocol.ts               # 前端协议类型
    ├── transport/                      # AgentTransport 抽象与 HttpWsTransport 实现
    ├── state/                          # workbenchStore / streamState / themeStore
    ├── lib/                            # format / diff / toolFormat / clipboard / windowBridge
    └── components/                     # TitleBar / Sidebar / ChatView / MessageView / Markdown
                                        # ToolCard / DiffView / ThinkingBlock / Composer
                                        # ModelThinkingPicker / ContextUsage / ExtensionUIPanel
                                        # WorkspacePicker / CommandPalette / ToastStack
```

---

## 2. 运行机制与安全约定

### 2.1 一体化双环境路由（`internal/hub`）
- **本机环境**（`envId = "local"`）直接由本地 `manager.Manager` 处理；
- **WSL 环境**（`envId = "wsl:<distro>"`）由 `WSLBackend` 自动发现（`wsl.exe -l -q`），按 `buildHash` 校验并按需部署内嵌的 `pierd.gz` 到 `~/.local/share/pier/pierd-<hash>`，在独立确定性端口上通过 `setsid` 常驻运行，由 Hub 统一桥接 HTTP 与 WebSocket，会话 ID 经 `envId` 作用域编码隔离。
- 粘贴 `\\wsl.localhost\<distro>\...` 或 `\\wsl$\<distro>\...` 时自动解析并切换至对应 WSL 环境与 Linux 路径。

### 2.2 监听与鉴权
- 默认监听 `127.0.0.1:19520`（桌面端若端口占用自动回退空闲端口）；本地令牌保存于 `~/.pier/token`（`0600`），`--no-auth` 仅用于本地测试。
- 所有 `/api/*` 与 `/ws` 执行同源 `Origin` 校验（仅放行 `127.0.0.1` / `localhost` 或同 Host）。
- `/health` 免鉴权；`/api/bootstrap` 仅同源可读；其余 `/api/*` 使用 `Authorization: Bearer <token>`，`/ws` 使用 `?token=<token>`。

### 2.3 会话保活、读盘秒开与空闲回收
- 1 个活跃会话对应 1 个独立 `pi --mode rpc` 子进程；关闭窗口不中断后台运行中的任务。
- **读盘秒开 + 后台异步拉起**：打开已有 `sessionFile` 时，先经 `TranscriptReader.ReadSessionFile` 直接读盘返回尾页消息与全量 `turns` 索引（`state.hydrating = true`），后台异步启动 `pi`；就绪后推送 `state_changed`（`hydrating = false`，补齐模型列表、命令列表与上下文用量）。在拉起期间发出的 `prompt` / `set_model` 等命令自动等待 `readyCh` 后无缝执行。
- **空闲回收**：默认 `15m`（`--idle-timeout` 可配，`0` 关闭）；仅当不在拉起中、非流式/非压缩且无活跃交互式 `pendingExtensionUI` 时回收，并广播 `process_exit`。

---

## 3. 核心协议模型（`internal/protocol`）

- `EnvironmentInfo`：`{ id, kind, label, distro?, homeDir?, available, running? }`
- `HistorySessionSummary`：`{ id, provider, envId?, envLabel?, sessionFile, cwd, title, firstPromptPreview?, lastPromptPreview?, model?, thinkingLevel?, lastActivityAt, isActive, isRunning }`
- `ActiveSessionState`：`{ sessionId, provider, envId?, envLabel?, cwd, sessionFile?, title?, model?, thinkingLevel, isStreaming, isCompacting, hydrating?, messageCount, pendingMessageCount, contextUsage?, availableModels?, commands?, pendingExtensionUI? }`
- `TurnSummary`：`{ index, messageIndex, messageId?, preview }`（轻量全量轮次索引，供左侧圆点导航使用）
- `SessionSnapshotResponse`：`{ state, messages, startIndex, totalMessages, hasMore, turns? }`
- `SessionMessagesResponse`：`{ messages, startIndex, endIndex, totalMessages, hasMore, turns? }`
- `ChatMessage`：`role` 为 `user | assistant | toolResult | bashExecution | custom`，`content` 支持 `text | thinking | image | toolCall`。
- `ExtensionUIRequest / ExtensionUIResponse`：承接 `notify / confirm / select / input / editor`。

---

## 4. HTTP REST API 契约

错误统一返回 `{"error":"..."}` 与对应 HTTP 状态码。

| Method | Path | 说明 |
| --- | --- | --- |
| `GET` | `/health` | 健康检查：`{ ok, version, buildHash?, distro }`（免鉴权） |
| `GET` | `/api/bootstrap` | 初始化信息：`{ token, distro, homeDir, defaultWorkspaces, defaultEnvId?, environments? }` |
| `GET` | `/api/environments` | 列出所有已发现环境：`{ defaultEnvId, environments }` |
| `GET` | `/api/sessions/history?envId=&cwd=&limit=100` | 聚合磁盘历史会话列表（叠加内存活跃/运行态），按 `lastActivityAt` 倒序 |
| `GET` | `/api/sessions/active` | 返回当前活跃会话列表：`{ sessions }` |
| `POST` | `/api/sessions/open` | 新建或恢复会话（Body 含 `provider/envId/cwd/sessionFile/model/thinkingLevel`），返回 `SessionSnapshotResponse`（尾页 + 全量 `turns`） |
| `GET` | `/api/sessions/{id}` | 获取单个活跃会话当前状态与尾页快照 `SessionSnapshotResponse` |
| `GET` | `/api/sessions/{id}/messages?before=&limit=24&fromIndex=` | 向上分页或按 `fromIndex` 连续补齐加载早期轮次，返回 `SessionMessagesResponse`（自动对齐轮次与 `toolCall/toolResult` 边界） |
| `DELETE` | `/api/sessions/{id}` | 关闭并回收该会话进程（不删磁盘 `.jsonl`），返回 `{ ok: true }` |
| `GET` | `/api/workspaces/dirs?envId=&path=` | 列出目标环境的目录列表（含 `isGit` 标记；Windows 根路径支持 `drives://`） |
| `GET` | `/api/workspaces/files?envId=&cwd=&q=&limit=30` | 模糊搜索工作区相对文件路径（跳过 `.git` / `node_modules` / `dist` / `vendor`），供 `@` 补全 |

---

## 5. WebSocket 实时事件协议（`/ws?token=...`）

### 5.1 客户端 -> 服务端（`ClientFrame`）

| `type` | 关键字段 | 说明 |
| --- | --- | --- |
| `subscribe` | `sessionId`, 可选 `skipSnapshot`, `knownTotalMessages` | 订阅会话事件；`skipSnapshot` 且 `knownTotalMessages` 与服务端一致时仅回 `state_changed`，否则回发尾页 `session_snapshot` |
| `unsubscribe` | `sessionId` | 取消订阅（不终止进程） |
| `prompt` / `steer` | `sessionId`, `message`, 可选 `images` | 发送消息 / 运行中插话 |
| `abort` | `sessionId` | 中断当前执行 |
| `compact` | `sessionId`, 可选 `customInstructions` | 手动压缩上下文 |
| `set_model` | `sessionId`, `provider`, `modelId` | 切换模型 |
| `set_thinking_level` | `sessionId`, `level` | 切换思考等级 |
| `extension_ui_response` | `sessionId`, `id`, `value / confirmed / cancelled` | 回写扩展交互结果 |
| `ping` | 无 | 心跳保活，服务端回 `pong` |

命令帧附带递增 `reqId`，服务端处理完毕或出错时返回 `ack`（`error != nil` 时即使无 `reqId` 也会回推错误 ack）。

### 5.2 服务端 -> 客户端（`ServerEvent`）

- `pong` / `ack`
- `session_snapshot`：含 `state`, `messages`, `startIndex`, `totalMessages`, `hasMore`, `turns`（前端重连收到尾页快照时，若与已加载前缀连续/重叠则合并保留前缀，不丢已加载历史页）
- `state_changed`：`{ state }`（用于推送异步拉起完成、模型/思考/上下文变更）
- `agent_start` / `turn_start` / `agent_end` / `agent_settled`
- `message_start` / `message_delta`（`text_delta` / `thinking_delta` / `toolcall_delta`） / `message_end`
- `tool_start` / `tool_update` / `tool_end`
- `compaction_start` / `compaction_end` / `auto_retry_start` / `auto_retry_end`
- `extension_ui_request` / `process_exit`

---

## 6. 前端界面与交互约定

- **布局**：42px 无系统边框自绘顶栏（`TitleBar`：`pier` 图标 + 侧边栏折叠 + `项目 / 会话` 面包屑 + `⋮` 菜单 + Win11 原生窗口按钮）+ 浅灰侧边栏（`+ 新建`、`搜索 Ctrl K`、按项目分组默认折叠 5 条、悬停渐隐操作菜单、底部 `设置` 与环境标识）+ 内嵌圆角主卡片。
- **对话与分页**：居中 `740px` 阅读列、左侧全量圆点定位（点击未加载早期圆点自动连续补齐并平滑定位）、向上滚至距顶 `< 140px` 自动分页并用 `useLayoutEffect` 锁定视口锚点；柔和浅灰代码块、`ThinkingBlock` 与 `ToolCard`（`read` / `edit` 行级 Diff / `bash`）。
- **输入控制**：圆角悬浮胶囊输入框（`Composer`），集成图片粘贴/上传、`@` 文件补全、`/` 命令补全、无边框合并式 `ModelThinkingPicker`、环形 `ContextUsage`（点击手动 `/compact`）与圆形发送/停止按钮。
