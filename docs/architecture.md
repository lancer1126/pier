# Pier 架构与协议契约（MVP v1）

本文档定义 **Pier（栈桥）** 的仓库布局、HTTP/WebSocket 协议契约、多 Provider 抽象接口、Pi 适配规范与前端传输约定。实现任务必须严格遵循本契约。

---

## 1. 仓库目录结构

```text
pier/
├── AGENTS.md                        # 项目定位与全局开发规范
├── go.mod                           # Go module: pier
├── go.sum
├── Makefile                         # 常用构建与测试入口
├── docs/
│   ├── architecture.md              # 本文件（架构与协议契约）
│   └── plans/                       # 任务单
├── cmd/
│   ├── pierd/                       # WSL 本地 Daemon 入口（Linux 二进制）
│   └── pier-desktop/                # Win11 MyGo 轻桌面壳入口（GOOS=windows CGO_ENABLED=0）
├── internal/
│   ├── protocol/                    # 前后端及双端共用的协议结构体（Session/Event/WS/API）
│   ├── rpc/                         # 底层 JSONL RPC 进程封装、帧解码器、超时分级与进程树强杀
│   ├── provider/                    # 通用 Agent Provider / RuntimeSession 接口
│   │   └── pi/                      # Pi Provider 实现（CLI RPC、事件映射、磁盘扫描、树回放）
│   ├── manager/                     # 会话池、多客户端事件扇出、空闲回收、工作区文件检索
│   └── server/                      # HTTP + WS 服务、安全鉴权、前端静态资源嵌入
│       └── webdist/                 # 前端构建产物嵌入目录（含 .gitkeep 占位）
└── web/                             # React 19 + Vite + TypeScript + Tailwind CSS 前端
    ├── src/
    │   ├── transport/               # 薄层 AgentTransport 接口与 WS/HTTP 实现
    │   ├── state/                   # 会话/Tab/消息/主题状态管理
    │   ├── components/              # 侧边栏、Tab 栏、对话流、Tool/Diff 卡片、输入控制条、扩展 UI、Ctrl+K
    │   └── styles/                  # 主题变量（暗色/浅色/跟随系统）
    └── package.json
```

---

## 2. 安全、部署与生命周期约定

### 2.1 监听与鉴权（防 CSWSH / 本地越权）
- 默认监听地址：`127.0.0.1:19520`（通过 `--addr` 或 `PIER_ADDR` 覆盖）。
- Daemon 启动时读取或生成随机 32 字节 hex 令牌保存于 `~/.pier/token`（权限 `0600`）；支持 `--no-auth` 仅供本地单测禁用。
- **同源校验**：所有 `/api/*` 与 `/ws` 请求检查 `Origin` 头（若存在，仅允许 `http://127.0.0.1:*`、`http://localhost:*` 或与请求 `Host` 同源）。
- **令牌校验**：
  - `/health`：免鉴权，返回 `{"ok":true,"version":"...","distro":"..."}`。
  - `/api/bootstrap`：仅允许同源页面读取（或直接由 `pierd` 在返回 `index.html` 时通过 `<meta name="pier-token" content="...">` 注入，同时提供开发模式 `/api/bootstrap` 返回 `{"token":"...","distro":"...","homeDir":"..."}` 以便 Vite proxy 调试）。
  - 其余 `/api/*` 需携带 `Authorization: Bearer <token>`；`/ws` 通过 `?token=<token>` 校验。

### 2.2 前端静态资源托管
- `pierd` 使用 `//go:embed all:webdist` 嵌入前端构建产物；未构建前 `webdist` 包含 `.gitkeep` 与极简兜底提示页。
- 开发模式支持 `--dev-proxy http://127.0.0.1:5173`，将非 `/health`、`/api/*`、`/ws` 请求反向代理到 Vite dev server。

### 2.3 会话保活与空闲回收
- 每个活跃会话对应 1 个独立 Provider 子进程（Pi 为 `pi --mode rpc`）。
- 断开 WebSocket 或关闭桌面窗口**不会**终止正在运行的会话进程；重新连接/订阅该会话后可继续接收实时事件与最新快照。
- 默认空闲回收时间：`15m`（可通过 `--idle-timeout` 配置，`0` 表示不自动回收）。仅当会话处于**非运行态（`!isStreaming && !isCompacting`）且无活跃扩展交互请求**，超过空闲时长后优雅关闭进程并从内存池移除；用户再次打开该会话时自动以 `--session <sessionFile>` 恢复。

---

## 3. 通用协议契约（`internal/protocol`）

### 3.1 核心数据模型

```ts
export type ProviderID = "pi" | string;
export type ThinkingLevel = "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max";

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[]; // 例如 ["text", "image"]
}

export interface ContextUsage {
  tokens?: number | null;
  contextWindow?: number | null;
  percent?: number | null;
}

export interface SlashCommand {
  name: string;
  description?: string;
  source: string;
  inputHint?: string;
}

export interface ImageAttachment {
  data: string;     // 纯 base64（不含 data: 前缀）
  mimeType: string; // 例如 "image/png"
  name?: string;
}

export interface HistorySessionSummary {
  id: string;                 // 会话稳定标识（Pi 为 session header id）
  provider: ProviderID;
  sessionFile: string;        // 磁盘 .jsonl 绝对路径
  cwd: string;                // 工作区目录绝对路径
  title: string;              // 优先 session_info.name，其次首条 user 消息截断
  firstPromptPreview?: string;
  lastPromptPreview?: string;
  model?: string;             // 例如 "provider/modelId"
  thinkingLevel?: ThinkingLevel;
  lastActivityAt: string;     // RFC3339
  isActive: boolean;          // 当前 Daemon 进程池中是否有活跃进程
  isRunning: boolean;         // 当前是否正在流式执行/压缩中
}

export interface ActiveSessionState {
  sessionId: string;          // Daemon 内部会话 ID（新建时生成 UUID；恢复历史时可用历史 ID 或映射）
  provider: ProviderID;
  cwd: string;
  sessionFile?: string;
  title?: string;
  model?: ModelInfo | null;
  thinkingLevel: ThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  messageCount: number;
  pendingMessageCount: number;
  contextUsage?: ContextUsage | null;
  availableModels?: ModelInfo[];
  commands?: SlashCommand[];
  pendingExtensionUI?: ExtensionUIRequest | null;
}
```

### 3.2 统一消息与内容块（回放与实时渲染共用）

```ts
export type ContentPart =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "image"; data?: string; mimeType: string; path?: string }
  | { type: "toolCall"; id: string; name: string; arguments: unknown };

export interface ChatMessage {
  id?: string;
  role: "user" | "assistant" | "toolResult" | "bashExecution" | "custom";
  timestamp?: number;
  // user / assistant / custom
  content?: ContentPart[];
  provider?: string;
  model?: string;
  stopReason?: string;
  errorMessage?: string;
  // toolResult
  toolCallId?: string;
  toolName?: string;
  result?: unknown;
  isError?: boolean;
  // bashExecution
  command?: string;
  output?: string;
  exitCode?: number | null;
  cancelled?: boolean;
}
```

### 3.3 扩展交互协议（`ExtensionUI`）

```ts
export interface ExtensionUIRequest {
  id: string;
  method: "notify" | "confirm" | "select" | "input" | "editor" | string;
  title?: string;
  message?: string;
  level?: "info" | "warning" | "error" | "success" | string;
  options?: Array<{ label: string; value: string; description?: string } | string>;
  placeholder?: string;
  defaultValue?: string;
  raw?: Record<string, unknown>;
}

export interface ExtensionUIResponse {
  id: string;
  value?: string;
  confirmed?: boolean;
  cancelled?: boolean;
}
```

---

## 4. HTTP REST API 契约

所有成功 JSON 响应返回对应数据结构；错误统一返回 `{"error":"..."}` 及合理 HTTP 状态码（`400/401/403/404/409/500`）。

| Method | Path | 说明 |
| --- | --- | --- |
| `GET` | `/health` | 健康检查：`{ ok, version, distro }`（免鉴权） |
| `GET` | `/api/bootstrap` | 前端初始化信息：`{ token, distro, homeDir, defaultWorkspaces }` |
| `GET` | `/api/sessions/history?cwd=&limit=100` | 直接读盘扫描历史会话列表，返回 `{ sessions: HistorySessionSummary[] }`，按 `lastActivityAt` 倒序 |
| `GET` | `/api/sessions/active` | 返回当前 Daemon 内存中活跃会话：`{ sessions: ActiveSessionState[] }` |
| `POST` | `/api/sessions/open` | 打开新会话或恢复历史会话。Body: `{ provider?: "pi", cwd: string, sessionFile?: string, model?: string, thinkingLevel?: string }`。返回 `{ state: ActiveSessionState, messages: ChatMessage[] }` |
| `GET` | `/api/sessions/:id` | 获取单个活跃会话的完整状态与历史消息：`{ state: ActiveSessionState, messages: ChatMessage[] }` |
| `DELETE` | `/api/sessions/:id` | 手动关闭并回收该活跃会话进程（不删磁盘 `.jsonl`），返回 `{ ok: true }` |
| `GET` | `/api/workspaces/dirs?path=` | 列出 WSL 目录（供新建会话目录选择器用），返回 `{ path, parent, entries: [{ name, path, isGit }] }` |
| `GET` | `/api/workspaces/files?cwd=&q=&limit=30` | 列出/模糊搜索工作区相对文件路径（自动跳过 `.git`、`node_modules`、`dist`、`vendor` 等），供 `@` 补全用，返回 `{ files: string[] }` |

---

## 5. WebSocket 实时事件协议（`/ws?token=...`）

客户端与服务端均发送 JSON 文本帧。

### 5.1 客户端 -> 服务端（`ClientFrame`）

| `type` | 必填字段 | 说明 |
| --- | --- | --- |
| `subscribe` | `sessionId` | 订阅某活跃会话的实时事件流；服务端立即回推一条 `session_snapshot` |
| `unsubscribe` | `sessionId` | 取消订阅（不终止会话进程） |
| `prompt` | `sessionId`, `message`, 可选 `images?: ImageAttachment[]` | 发送提示词（Pi 侧默认附带 `streamingBehavior: "followUp"`，图片不支持时落盘兜底） |
| `steer` | `sessionId`, `message`, 可选 `images?: ImageAttachment[]` | 运行中插话 |
| `abort` | `sessionId` | 中断当前执行（短超时 5s 升级强杀进程组） |
| `compact` | `sessionId`, 可选 `customInstructions` | 手动压缩上下文（无超时） |
| `set_model` | `sessionId`, `provider`, `modelId` | 切换模型 |
| `set_thinking_level` | `sessionId`, `level` | 切换思考等级 |
| `extension_ui_response` | `sessionId`, `id`, 可选 `value`/`confirmed`/`cancelled` | 回写扩展交互结果 |
| `ping` | 无 | 保活心跳，服务端回 `pong` |

所有命令帧可携带可选 `reqId?: string`，服务端处理完（或出错时）回推 `{ type: "ack", reqId, sessionId, ok, error? }`。

### 5.2 服务端 -> 客户端（`ServerEvent`）

所有会话事件统一结构：`{ type: string, sessionId: string, ... }`：

- `pong`：`{ type: "pong" }`
- `ack`：`{ type: "ack", reqId, sessionId?, ok: boolean, error?: string }`
- `session_snapshot`：`{ type: "session_snapshot", sessionId, state: ActiveSessionState, messages: ChatMessage[] }`
- `state_changed`：`{ type: "state_changed", sessionId, state: ActiveSessionState }`
- `agent_start` / `turn_start` / `agent_end` / `agent_settled`
- `message_start`：`{ type: "message_start", sessionId, message: ChatMessage }`
- `message_delta`：`{ type: "message_delta", sessionId, deltaType: "text_delta"|"thinking_delta"|"toolcall_delta", contentIndex: number, delta: string }`
- `message_end`：`{ type: "message_end", sessionId, message: ChatMessage }`
- `tool_start`：`{ type: "tool_start", sessionId, toolCallId, toolName, args }`
- `tool_update`：`{ type: "tool_update", sessionId, toolCallId, toolName, partialResult }`
- `tool_end`：`{ type: "tool_end", sessionId, toolCallId, toolName, result, isError }`
- `compaction_start` / `compaction_end`：`{ reason?, errorMessage?, aborted? }`
- `auto_retry_start` / `auto_retry_end`：`{ attempt, maxAttempts?, delayMs?, errorMessage?, success?, finalError? }`
- `extension_ui_request`：`{ type: "extension_ui_request", sessionId, request: ExtensionUIRequest }`
- `process_exit`：`{ type: "process_exit", sessionId, error }`

---

## 6. Pi Provider 适配强制规则

1. **进程启动**：`pi --mode rpc [--model <model>] [--thinking <level>] [--session <jsonlPath>]`，在目标 `cwd` 下运行；Linux 下设置 `SysProcAttr{Setpgid: true}` 以便按负 PID 强杀整棵进程树。
2. **严格 LF 分帧与防 OOM**：写入 `stdin` 严格追加 `\n`（绝不写 `\r\n`）；读取 `stdout` 按 `\n` 切分，单行上限 `16MB`（超限返回错误并截断丢弃残余字节防 OOM），支持 `rpc_chunk` 分片重组（`maxReassembled = 64MB`）。
3. **超时分级**：
   - 控制命令（`get_state`、`get_available_models`、`set_model`、`set_thinking_level`、`get_commands`、`get_session_stats`、`steer`）：`30s` 超时。
   - 长耗时命令（`prompt`、`compact`）：**无超时**（仅受进程退出或会话销毁取消）。
   - 停止命令（`abort`、`clear_queue`）：`5s` 超时，超时未返回时立刻对 `-pgid` 发送 `SIGKILL`。
4. **`followUp` 避坑**：发送 `prompt` 时默认附带 `"streamingBehavior": "followUp"`。
5. **图片兜底**：发送带图片的消息前检查当前模型 `input` 是否包含 `"image"`；不支持时将图片写入临时目录（如 `/tmp/pier-images/<uuid>.<ext>`），并将 `[Image available at: <path>]` 拼入 `message` 末尾，不再在 `images` 字段中传给 Pi。
6. **历史会话直读盘**：
   - 目录解析顺序：`PI_CODING_AGENT_SESSION_DIR` -> `settings.json`（项目 `.pi/settings.json` 优先于 `<agentDir>/settings.json`）中的 `sessionDir` -> `<agentDir>/sessions`（`<agentDir>` 尊重 `PI_CODING_AGENT_DIR`，默认 `~/.pi/agent`）。
   - 列表页按 `mtime` 倒序，单文件读**头部 64KB**（若未找到首条 user 消息且文件 >= 64KB，扩读至 **1MB**）与**尾部 256KB**。
   - 回放时直接读 `.jsonl` 文件，按 `id`/`parentId` 树回溯 `activeBranch`（兼容 `version === 1` 线性格式与无 `id` 的 `session_info` 节点，跳过 `system`/`branchSummary`/`compactionSummary` 内部消息）。

---

## 7. 前端解耦与 UI 规范

- **传输层解耦**：业务组件只依赖 `web/src/transport/AgentTransport.ts` 抽象接口（`openSession`、`listHistory`、`listDirs`、`searchFiles`、`subscribe`、`sendCommand`、`onEvent`、`onConnectionChange`），不耦合具体桌面框架 IPC。
- **布局与视觉**：极简双栏 + 顶部多 Tab + `Ctrl+K` 快捷面板；暗色 + 浅色 + 跟随系统三态切换，低饱和中性灰、高对比代码与行级 Diff 视图（参考原型风格）。
- **工具卡片规范**：
  - `read`：默认折叠单行卡片，展示文件路径与行范围，展开显示代码内容。
  - `edit`：默认展开，展示清晰的红/绿行级 Unified Diff（若 Pi tool result 或 args 中包含 `oldText`/`newText` 或 `diff`，均优雅渲染）。
  - `bash`：展示命令、退出码/运行态呼吸点、流式实时输出终端块。
- **构建产物**：`web` 构建输出到 `../internal/server/webdist`（`emptyOutDir: true` 并保留或自动兼容嵌入），供 `pierd` 直接 `go:embed`。
