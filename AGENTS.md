# AGENTS.md — Pier 开发指南

本文件记录 **Pier** 的定位、技术选型、核心架构约定与参考资料。项目当前处于规划初期（尚未初始化框架），后续编写代码或演进架构时请以此文件为基准。

---

## 1. 项目定位

**Pier**（栈桥）是一个面向个人日常开发的**极简、轻量桌面端 Coding Agent 工作台**，运行在 **Windows 11** 桌面，主要连接 **WSL（Linux）** 中本机安装的命令行 Coding Agent。

核心原则：

- **极致轻量，拒绝 Electron**：安装包与常驻内存尽可能小，启动迅速。
- **界面简洁克制**：替代不习惯的 TUI，聚焦对话流、工具调用/Diff 展示、多会话切换与高频控制，不做臃肿堆砌。
- **不绑定单一 Agent**：首发接入本机安装的 **Pi**（`pi`），但命名、目录结构、协议层与 UI 状态均按多 Provider 抽象设计，便于后续扩展支持 Claude Code、Codex、OpenCode、Oh My Pi 等其他 Agent。

---

## 2. 技术选型与总体架构

### 2.1 桌面框架：`MyGo`（WebView2 模式）

- 选用 **`egoist/mygo`**（纯 Go、零 CGO `CGO_ENABLED=0`），在 Win11 上通过 Win32/COM 系统调用直接复用系统内置的 **Microsoft Edge WebView2**（Chromium 内核）。
- **明确采用 WebView2 + 现代 Web 前端模式**，不选用纯 Go GPU 原生 UI 模式：聊天/开发类客户端的核心体验在流式 Markdown、代码高亮、Diff 视图、文本选区与中文 IME 输入，WebView2 的开发效率与交互质量远高于纯原生手搓；同时因为只面向 Win11 单平台，不存在 Tauri 在 macOS/Linux 上饱受诟病的 WebKit 兼容性割裂问题。
- **前端通信解耦**：前端不直接把业务逻辑写死在任何桌面框架的私有 IPC 上，应抽出一层薄的 `AgentTransport` 接口（如 `send()` / `onEvent()`），确保前端与底层框架/传输方式解耦。

### 2.2 核心运行架构：WSL Daemon + Win11 轻壳（C/S 分离）

**不从 Win11 桌面端直接为每个会话 `spawn("wsl.exe", ...)`**，而是采用与成熟项目 Paseo 一致的 **WSL 内常驻 Daemon + Win11 轻壳通过本地网络通信** 架构：

1. **WSL 侧：极简本地 Daemon（Go）**
   - 直接运行在 WSL（Linux）环境中，监听 `127.0.0.1:<port>`，提供 HTTP + WebSocket 接口（依赖 WSL2 自动 `localhost` 端口转发供 Win11 访问）。
   - 在原生 Linux 环境下直接拉起各 Agent CLI 子进程、原生读写 `~/.pi/agent/sessions` 等本地目录、列出项目文件树与 Git Diff，彻底避开 `wsl.exe` 非登录 shell 缺 `PATH`、跨 `\\wsl.localhost` 文件 I/O 卡顿以及孤儿进程难以清理的问题。
   - **会话保活**：关闭 Win11 桌面窗口不会中断 WSL 中正在运行的 Agent 任务，重新打开窗口即可接回实时事件流。
   - Win11 壳与 WSL Daemon 同为 Go 编写，可共用一套协议结构体定义，分别编译为轻量化单文件二进制。
2. **Win11 侧：MyGo 轻桌面壳**
   - 启动时先探测 `http://127.0.0.1:<port>/health`；
   - 若 Daemon 未运行，则静默执行一次 `wsl.exe -d <distro> -- ...` 将 WSL 内的 Daemon 拉起至后台；
   - 随后 WebView2 直接加载界面并连接 `ws://127.0.0.1:<port>`。
   - 仅在涉及 Windows 文件拖拽或路径打开时，按需处理 `\\wsl.localhost\<distro>\...` 与 Linux 路径 `/...` 的映射。

---

## 3. 多 Agent 抽象与首发 Provider（Pi）对接规范

服务端应将「通用会话/消息/工具调用/交互询问事件流」与「具体 Provider 适配器」解耦，首发先实现 `pi` Provider。

### 3.1 Pi 进程与启动约定

- **进程模型**：1 个活跃会话对应 1 个独立的 `pi` 常驻子进程，互不干扰（天然支持多仓库/多 Tab 并行）。
- **启动命令**：
  ```bash
  pi --mode rpc [--model <model>] [--thinking <level>] [--session <jsonl文件路径>] [--no-session]
  ```
- 恢复历史会话时，将对应 `.jsonl` 文件路径传给 `--session` 即可续聊。

### 3.2 底层 JSONL RPC 通信与避坑清单

- **严格 LF 分帧**：`stdin` 写入 `JSON.stringify(cmd) + "\n"`（严禁 `\r\n`）；`stdout` 严格按 `\n` 切分 JSONL，限制单行最大字节数防止 OOM，并预留对大帧分片（如 `rpc_chunk`）的兼容意识。
- **请求/响应配对**：发送控制命令时附带递增 `id`（如 `req_1`），收到 `{ type: "response", id, success, data, error }` 时匹配回调；其余帧作为事件广播。
- **超时分级**：
  - 短平快控制命令（`get_state`、`get_available_models`、`set_model`、`set_thinking_level`、`get_commands`、`get_session_stats` 等）：设置常规超时（如 30s–60s）。
  - 长耗时命令（`prompt`、`compact`）：**必须设为无超时**（`prompt` 在扩展 preflight 等待用户输入或自动压缩时可能长时间挂起，`compact` 需等大模型完成）。
- **`prompt` 排队避坑**：发送 `prompt` 命令时默认附带 `streamingBehavior: "followUp"`。Pi 可能因扩展消息或后台任务抢先进入 busy 状态但尚未发出 `agent_start`，裸发 `prompt` 会报错，带 `followUp` 可在忙时自动排队、空闲时自动忽略。
- **停止与进程树清理**：`abort` / `clear_queue` 设置较短超时（如 5s），超时未响应则升级为强杀整棵进程组/进程树（`SIGKILL`），防止卡死的 bash/工具子进程成为孤儿。
- **图片附件兜底**：发送图片前检查当前模型的 `input` 能力是否包含 `"image"`；不支持时将图片落盘为临时文件，以 `[Image available at: <path>]` 形式拼入文本提示。

### 3.3 核心事件与 Extension 交互 UI

- **流式事件映射**：
  - 回合与消息：`agent_start`、`turn_start`、`message_start`、`message_update`（含 `text_delta`、`thinking_delta`、`toolcall_delta`）、`message_end`、`agent_end`、`agent_settled`。
  - 工具执行：`tool_execution_start`、`tool_execution_update`（流式输出）、`tool_execution_end`。
  - 系统状态：`compaction_start` / `compaction_end`、`auto_retry_start` / `auto_retry_end`、`thinking_level_changed`。
- **支持扩展交互弹窗（`extension_ui_request`）**：
  - 当 Pi 扩展调用 `ctx.ui.select / confirm / input / editor / notify` 时，会推送 `{ type: "extension_ui_request", id, method, ... }`。
  - `notify` 渲染为通知条；`select / confirm / input / editor` 渲染为前端交互卡片/弹窗，用户操作后往 `stdin` 回写：
    ```json
    { "type": "extension_ui_response", "id": "<request_id>", "value": "..." }
    ```
    （`confirm` 回 `confirmed: true/false`，取消回 `cancelled: true`）。

### 3.4 历史会话扫描与回放（直接读盘）

- **不通过批量启动 `pi` 进程获取历史列表**，直接扫描磁盘上的会话目录（默认 `~/.pi/agent/sessions`，同时尊重 `PI_CODING_AGENT_DIR`、`PI_CODING_AGENT_SESSION_DIR` 及 `settings.json` 中的 `sessionDir`）：
  - **列表页加速**：按文件 `mtime` 倒序，只读取每个 `.jsonl` 文件的**头部 64KB**（解析首行 session header 的 `id`/`cwd`、首条 user 消息）与**尾部 256KB**（获取最新标题 `session_info`、模型、最后一条消息与最后活跃时间）。
  - **完整历史回放**：从 `get_state` 获取 `sessionFile` 路径直接读盘，根据条目的 `id` / `parentId` 树结构回溯出当前活跃分支（`activeBranch`），以保留 compaction 之前的完整上下文历史。

### 3.5 进阶能力预留（按需演进，不放入 MVP）

- 若后续需要原生 RPC 未直接暴露的能力（如 `/tree` 对话树回退/分叉、追加 System Prompt），可参考 Paseo 的做法：启动 `pi` 时通过 `--extension` 临时注入极简桥接脚本，在内部调用 `ctx.navigateTree()` / `before_agent_start`，并借道 `ctx.ui.notify` 带特定前缀标记将结构化 JSON 结果回传给宿主进程。

---

## 4. MVP 功能范围规划

第一版聚焦日常高频开发体验，保持克制：

1. **工作区与历史会话列表**：选择 WSL 项目目录，快速浏览/恢复历史会话，支持多 Tab 并行会话。
2. **流式对话视图**：流式 Markdown 渲染、Thinking 思考过程折叠块、Tool Call（`read`/`edit` Diff/`bash` 实时输出）折叠卡片。
3. **高频控制条**：中断（`abort`）、运行中插话（`steer`）、切换模型、切换思考等级、手动压缩（`compact`）、上下文用量显示。
4. **扩展交互支持**：统一承接 `extension_ui_request` 的确认/选择/输入弹窗与通知。
5. **输入体验**：多行输入、粘贴图片、工作区文件 `@` 引用补全、斜杠命令（`get_commands`）触发。

---

## 5. 参考项目（Paseo）

本机已克隆成熟项目 **`/home/github/paseo`**，在设计协议适配、异常处理与工程细节时**可直接查阅参考**：

| 参考主题 | Paseo 对应路径 |
| --- | --- |
| Pi RPC 全部命令与事件类型定义 | `/home/github/paseo/packages/server/src/server/agent/providers/pi/rpc-types.ts` |
| Pi 启动参数与会话接口抽象 | `/home/github/paseo/packages/server/src/server/agent/providers/pi/runtime.ts` |
| Pi CLI Runtime（`followUp`、统计兜底等） | `/home/github/paseo/packages/server/src/server/agent/providers/pi/cli-runtime.ts` |
| 底层 JSONL 进程管理、超时分级与树级强杀 | `/home/github/paseo/packages/server/src/server/agent/providers/jsonl-rpc-process.ts` |
| JSONL 帧解码器（防 OOM 上限与分片重组） | `/home/github/paseo/packages/server/src/server/agent/providers/jsonl-frame-decoder.ts` |
| Pi 事件流映射、`extension_ui_request` 与临时扩展注入 | `/home/github/paseo/packages/server/src/server/agent/providers/pi/agent.ts` |
| 磁盘扫描历史会话列表（头 64KB + 尾 256KB 优化） | `/home/github/paseo/packages/server/src/server/agent/providers/pi/session-descriptor.ts` |
| 磁盘回放 `.jsonl` 树结构活跃分支还原 | `/home/github/paseo/packages/server/src/server/agent/providers/pi/transcript.ts` |
| C/S 连接模式与文档参考 | `/home/github/paseo/public-docs/connectivity.zh-CN.md` |

> **借鉴原则**：只吸收 Paseo 经过实战打磨的协议处理、稳定性细节与避坑经验，**不照搬**其庞大的多端同步、移动端中继、复杂插件体系与重型权限抽象，始终保持 Pier 的轻盈与简洁。
