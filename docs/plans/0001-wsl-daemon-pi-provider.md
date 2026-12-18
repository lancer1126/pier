# Task 0001: WSL Daemon 核心服务与 Pi Provider 完整实现

## 1. 目标与依据

在 Go module `pier` 中实现 WSL 侧本地常驻 Daemon（`pierd`），提供完整的 HTTP + WebSocket API、通用多 Provider 抽象、Pi RPC 适配、历史会话直读盘与活跃分支回放、会话池保活与空闲回收、工作区文件与目录检索以及本地安全防护。

开始前**必须阅读**：
- `AGENTS.md`
- `docs/architecture.md`（设计文档已定稿，**不要修改**）
- 如需查阅 Pi RPC 细节，可只读参考 `/home/github/paseo/packages/server/src/server/agent/providers/pi/` 与 `jsonl-frame-decoder.ts`

---

## 2. 范围与约束

- **允许修改/创建的范围**：`go.mod`、`go.sum`、`cmd/pierd/**`、`internal/protocol/**`、`internal/rpc/**`、`internal/provider/**`、`internal/manager/**`、`internal/server/**`
- **禁止修改**：`AGENTS.md`、`docs/architecture.md`、`web/**`、`cmd/pier-desktop/**`
- **依赖约束**：尽量依赖 Go 标准库，仅允许引入成熟轻量的必要库（如 `github.com/gorilla/websocket` 或 `github.com/coder/websocket`、`github.com/google/uuid`）。保持 `CGO_ENABLED=0` 可编译。
- **禁止操作**：不执行 `git push`；不访问主工作区之外的项目；不启动长驻后台进程残留；单元测试中不要调用真实付费大模型 API（使用 fake/mock RPC 进程或脚本做单元测试）。

---

## 3. 编号规则与详细接口

### R1. `internal/protocol` 协议结构体
- 定义与 `docs/architecture.md` 第 3、4、5 节 JSON 字段名（camelCase）完全一致的 Go 结构体，供 `pierd` 与未来 `pier-desktop` 共用。
- 包含：`ModelInfo`、`ContextUsage`、`SlashCommand`、`ImageAttachment`、`HistorySessionSummary`、`ActiveSessionState`、`ContentPart`、`ChatMessage`、`ExtensionUIRequest`、`ExtensionUIResponse`、`ClientFrame`、`ServerEvent`、REST 请求/响应类型。

### R2. `internal/rpc` 底层 JSONL RPC 进程与解码器
- **R2.1 帧解码器（`FrameDecoder`）**：
  - 严格按 `\n`（LF）切分帧，绝不将 `\r` 当作帧分隔符。
  - 单行最大字节数默认 `16 * 1024 * 1024`（16MB，可配置用于测试）；超过上限时返回明确错误并排空该超长行直至下一个 `\n`，防止 OOM。
  - 兼容 `type == "rpc_chunk"` 分片重组（字段 `chunkId`, `index`, `count`, `byteLength`, `data` 为 base64，重组上限 64MB，乱序/长度不符时报错并重置重组状态）。
- **R2.2 JSONL 进程封装（`Process`）**：
  - Linux 下启动子进程时设置 `SysProcAttr{Setpgid: true}`。
  - 写入 `stdin` 严格追加单个 `\n`（无 `\r\n`），并发写入加锁保护。
  - 递增请求 ID（`req_1`, `req_2`, ...），收到 `{"type":"response","id":"..."}` 时精准匹配对应等待者；其余 JSON 帧通过事件回调广播。
  - 超时分级：
    - `Request(ctx, cmd, timeout)`：支持指定超时（默认 30s）与 `NoTimeout`（`timeout <= 0`，仅受 `ctx` 或进程退出取消）。
    - `StopWork(ctx, cmd, timeout)`（用于 `abort` / `clear_queue`，默认 5s）：超时未收到响应时立即调用 `syscall.Kill(-pgid, syscall.SIGKILL)` 强杀整棵进程组，并返回明确结果/错误。
  - `Close()`：先尝试关闭 stdin / 发 `SIGTERM` 给进程组，宽限期（如 2s）后发 `SIGKILL` 给 `-pgid`，避免孤儿进程。

### R3. `internal/provider` 通用接口与 `internal/provider/pi` 实现
- **R3.1 通用抽象**：在 `internal/provider` 定义与具体 Agent 解耦的 `Provider` 与 `RuntimeSession` 接口（支持 `Name()`, `ListHistory()`, `StartSession()`, `Prompt()`, `Steer()`, `Abort()`, `Compact()`, `SetModel()`, `SetThinkingLevel()`, `RespondExtensionUI()`, `GetState()`, `GetHistory()`, `GetAvailableModels()`, `GetCommands()`, `Subscribe()`, `Close()`）。
- **R3.2 Pi CLI 启动与命令**：
  - 支持配置命令路径（默认 `pi`，环境变量 `PI_COMMAND` 覆盖，测试可注入自定义 fake command）。
  - 启动参数：`--mode rpc`，按需附加 `--model`、`--thinking`、`--session <sessionFile>`。
  - `Prompt`：默认附加 `"streamingBehavior": "followUp"`，使用**无超时**调用；发送图片前检查当前会话状态中的 `model.Input` 是否包含 `"image"`，若不支持则将图片落盘至 `os.TempDir()/pier-images/<uuid>.<ext>` 并把 `[Image available at: <path>]` 拼入文本消息末尾，且不传 `images` 字段给 Pi。
  - `Compact`：使用**无超时**调用。
  - `Abort`：使用 5s `StopWork`，超时升级进程组 `SIGKILL`。
  - `RespondExtensionUI`：向 `stdin` 写入 `{ "type": "extension_ui_response", "id": ..., "value": ..., "confirmed": ..., "cancelled": ... }`。
- **R3.3 事件映射**：
  - 将 Pi 原始事件（`agent_start`、`turn_start`、`message_start`、`message_update` 内的 `text_delta`/`thinking_delta`/`toolcall_delta`、`message_end`、`tool_execution_start`/`update`/`end`、`compaction_start`/`end`、`auto_retry_start`/`end`、`thinking_level_changed`、`agent_end`、`agent_settled`、`extension_ui_request`、`process_exit`）标准化映射为 `protocol.ServerEvent`，并同步更新内存中的会话状态（`isStreaming`, `isCompacting`, `thinkingLevel`, `pendingExtensionUI` 等）。
- **R3.4 历史会话直读盘扫描（`ListHistory`）**：
  - 按 `docs/architecture.md` 6.6 解析会话目录（`PI_CODING_AGENT_SESSION_DIR` > 项目 `.pi/settings.json` 的 `sessionDir` > `<agentDir>/settings.json` 的 `sessionDir` > `<agentDir>/sessions`；`<agentDir>` 尊重 `PI_CODING_AGENT_DIR`，默认 `~/.pi/agent`）。
  - 递归收集 `.jsonl`，按文件 `mtime` 倒序排列。
  - 每个文件只读**头部 64KB**（解析第 1 行 `type=="session"` 的 `id`/`cwd`，扫描首条 user 消息与元数据；若前 64KB 未找到首条 user 消息且读满 64KB，扩读至 **1MB**）与**尾部 256KB**（倒序取最新 `session_info.name`、模型、思考等级、最后一条 user 消息与时间戳）。
  - 支持按 `cwd` 过滤（规范化路径比对）与 `limit` 截断。
- **R3.5 完整历史回放（`ReadTranscript`）**：
  - 读取 `.jsonl` 文件，检查首行 `type=="session"`；若 `version == 1` 按线性顺序读取，否则按 `id` / `parentId` 树结构从最后有效节点回溯还原 `activeBranch`（跳过无 `id` 的 `session_info`；若条目紧跟无 `id` 的 `session_info` 或为 `model_change` 允许缺失 `parentId` 作为根；检测环路防止死循环）。
  - 跳过 `system`、`branchSummary`、`compactionSummary` 内部消息；转换 `user`、`assistant`、`toolResult`、`bashExecution`、`custom`（含 `custom_message`）为标准 `protocol.ChatMessage`。
  - 对全新会话尚未落盘（`ENOENT` 且 `messageCount == 0`）返回空消息切片而非错误。

### R4. `internal/manager` 会话池与工作区服务
- 管理活跃会话映射（按 `sessionId` 以及 `sessionFile` 去重：打开同一个已活跃的 `sessionFile` 复用现有活跃会话，不重复拉起进程）。
- 支持多 WebSocket 客户端订阅同一会话（扇出广播），并在订阅或会话状态变更时维护最新快照（含实时累积的消息记录，以便刷新页面/重连后能看到完整记录）。
- **空闲回收器**：后台定时器按间隔巡检，当某会话 `!isStreaming && !isCompacting && pendingExtensionUI == nil` 且距最后活动时间超过 `idleTimeout`（默认 15m，`0` 禁用）时，优雅关闭该进程并从活跃池移除。
- **工作区目录浏览（`ListDirs`）**：返回指定路径下子目录列表（按名称排序，标注是否含 `.git`，跳过无权限项，默认空路径返回 `$HOME`）。
- **工作区文件搜索（`SearchFiles`）**：在 `cwd` 内安全遍历（禁止目录穿越），自动跳过 `.git`、`node_modules`、`dist`、`build`、`vendor`、`.next`、`.venv`、`__pycache__`，支持不区分大小写的子串/模糊匹配，返回相对路径列表（限制最大扫描数防止超大目录卡死）。

### R5. `internal/server` HTTP + WS 服务与安全鉴权
- 完整实现 `docs/architecture.md` 第 2、4、5 节的所有路由与 WebSocket 帧处理。
- 鉴权：
  - 默认自动加载或创建 `~/.pier/token`（0600 权限，32 字节 hex）；支持配置覆盖路径与 `DisableAuth`（用于单测）。
  - `/health` 免鉴权；`/api/bootstrap` 仅允许同源/无 Origin（本机）访问并返回 token；其他 `/api/*` 要求 `Authorization: Bearer <token>`；`/ws` 要求 `?token=<token>`。
  - Origin 校验：存在 `Origin` 头时仅允许 `http://127.0.0.1(:port)`、`http://localhost(:port)` 或与请求 `Host` 相同。
- 前端静态资源托管：
  - `//go:embed all:webdist` 嵌入 `internal/server/webdist`。
  - 返回 `index.html` 时将 `<meta name="pier-token" content="<token>">` 注入 `<head>` 内（若文件存在）；若 `webdist/index.html` 不存在，返回简洁兜底提示页。
  - 若配置了 `--dev-proxy`，将非 `/health`、`/api/*`、`/ws` 请求反向代理到目标地址。
- `cmd/pierd/main.go`：解析命令行参数（`--addr` 默认 `127.0.0.1:19520`，`--idle-timeout` 默认 `15m`，`--dev-proxy`，`--token-file`，`--no-auth`，`--version`），处理 `SIGINT`/`SIGTERM` 优雅关闭所有活跃子进程并退出。

---

## 4. 验收场景与验证命令

请编写充分的单元测试与集成测试（使用 fake/stub 子进程模拟 Pi RPC，覆盖正常与异常路径）：
1. 帧解码器测试：严格 LF（`\r\n` 处理、半包拼接）、超长行防 OOM 恢复、`rpc_chunk` 正常重组与异常分片报错。
2. 进程与超时测试：请求/响应 `id` 配对、控制命令超时、`prompt`/`compact` 无超时、`abort` 5s 超时后强杀包含孙子进程的进程组（验证子进程树确实退出）。
3. Pi Provider 测试：`followUp` 携带验证、图片能力支持 vs 不支持落盘兜底、事件流映射、`extension_ui_request`/`response` 闭环。
4. 历史扫描与回放测试：头 64KB + 扩 1MB + 尾 256KB 解析、环境变量/settings.json 优先级、`activeBranch` 分叉树回溯、v1 线性兼容、跳过内部消息。
5. HTTP/WS 服务与安全测试：鉴权拦截（无 token / 错 token / 跨站 Origin 拒绝）、`/health`、`/api/sessions/open`、WS 订阅/prompt/流式事件/重连快照、空闲超时回收、工作区目录与文件搜索。

运行验证命令：
```bash
export PATH="/root/.local/bin:/root/.nvm/versions/node/v22.23.5/bin:/usr/local/go/bin:$PATH"
CGO_ENABLED=0 go test -race -v ./...
CGO_ENABLED=0 go build -o /tmp/pierd-test ./cmd/pierd
rm -f /tmp/pierd-test
```

---

## 5. 交付报告要求

完成后在当前分支提交一次（中文或英文 Conventional Commit），并在最终回复中提供：
1. 改动文件清单；
2. R1–R5 每条规则对应的实现文件与符号位置；
3. 所有自行决定的细节说明；
4. 实际运行的测试与构建命令及完整通过结果；
5. 新增的第三方依赖清单。
