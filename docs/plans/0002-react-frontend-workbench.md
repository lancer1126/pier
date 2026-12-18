# Task 0002: React 19 + Vite + TypeScript + Tailwind 前端工作台（MVP）

## 1. 目标与依据

在 `web/` 目录实现 **Pier（栈桥）** 的极简桌面 Coding Agent 前端工作台，严格对接 `docs/architecture.md` 定义的 HTTP + WebSocket 契约，并按已确认的视觉/交互规范（极简双栏 + 顶部多 Tab + `Ctrl+K` 快捷切换 + 暗色/浅色/跟随系统主题，Linear / Zed 克制风格）落地完整 MVP 功能。

开始前**必须阅读**：
- `AGENTS.md`
- `docs/architecture.md`（设计文档已定稿，**不要修改**）

---

## 2. 范围与约束

- **允许修改/创建的范围**：`web/**`
- **禁止修改**：`AGENTS.md`、`docs/architecture.md`、`go.mod`、`cmd/**`、`internal/**`（构建输出目标配置为 `../internal/server/webdist`，但**不要**把构建产物提交到 git，`.gitignore` 已忽略 `internal/server/webdist/*`）
- **环境注意（WSL）**：执行 `node`/`npm`/`pnpm` 前**必须**设置：
  ```bash
  export PATH="/root/.local/bin:/root/.nvm/versions/node/v22.23.5/bin:$PATH"
  ```
- **技术栈与依赖**：
  - React 19 + Vite + TypeScript + Tailwind CSS（优先 pnpm 安装依赖）
  - 优先复用成熟轻量库，不手搓 Markdown / 代码高亮 / Diff 解析（如 `react-markdown` + `remark-gfm`、`lucide-react` 等；注意控制包体轻盈，不引入重型编辑器如 Monaco）
- **禁止操作**：不执行 `git push`；不访问主工作区之外的项目；不残留运行中的 Vite dev server。

---

## 3. 编号规则与功能细则

### R1. 传输层解耦（`web/src/transport/`）
- 定义薄层 `AgentTransport` 接口（`web/src/transport/types.ts`），业务组件和状态层只依赖该接口，不直接操作 `fetch` / `WebSocket` 细节，也不绑定任何桌面框架私有 IPC。
- 实现 `HttpWsTransport`（`web/src/transport/httpWsTransport.ts`）：
  - **Token 获取**：优先读取 `<meta name="pier-token" content="...">`；若为空（Vite 开发期）则请求 `GET /api/bootstrap` 获取 `token`、`distro`、`homeDir`、`defaultWorkspaces`。
  - **REST 方法**：`getBootstrap()`、`listHistory(cwd?, limit?)`、`listActiveSessions()`、`openSession(req)`、`getSession(id)`、`closeSession(id)`、`listDirs(path?)`、`searchFiles(cwd, q, limit?)`。均自动附带 `Authorization: Bearer <token>`。
  - **WS 长连接**：连接 `/ws?token=<token>`，支持指数退避自动重连（如 500ms -> 5s）、定时 `ping`/`pong` 保活；重连后自动重新 `subscribe` 所有当前打开的 Tab 会话，确保关窗/断线后无缝恢复实时流与快照。
  - **命令发送**：`subscribe`、`unsubscribe`、`prompt`、`steer`、`abort`、`compact`、`setModel`、`setThinkingLevel`、`respondExtensionUI`。
  - **事件订阅**：`onEvent(handler)` 与 `onConnectionChange(handler)`。
- `vite.config.ts`：
  - 配置开发代理：`/health`、`/api` -> `http://127.0.0.1:19520`，`/ws` -> `ws://127.0.0.1:19520`（`ws: true`）。
  - 配置构建输出：`outDir: '../internal/server/webdist'`，`emptyOutDir: false`（或保留 `.gitkeep`），确保构建后 `pierd` 可直接 `go:embed`。

### R2. 视觉主题与整体布局
- **主题切换**：支持 `system`（默认跟随 `prefers-color-scheme`）/ `dark` / `light` 三态切换并持久化到 `localStorage`。采用低饱和中性灰、1px 细腻边框、高对比代码区与清晰红绿 Diff（Linear / Zed 克制质感）。
- **极简双栏 + 顶部多 Tab**：
  - **左侧可折叠侧边栏**（默认展开，宽约 260px，窄屏支持抽屉折叠）：
    - 顶部展示 Pier 标志、Daemon 连接状态（绿点已连接 / 黄点重连中 / 红点断开 + WSL distro 名）、主题切换按钮与折叠按钮。
    - 「新建会话」按钮（弹出简洁的 WSL 目录选择器，调用 `listDirs` 浏览并确认工作区目录，可展示最近工作区快捷项）+ 历史会话搜索框。
    - 按工作区（`cwd`）分组的历史会话列表：显示项目名、会话标题、相对时间、运行中呼吸点（`isRunning`）与活跃标记（`isActive`）。点击任意历史会话即在顶部 Tab 打开（已打开则切换聚焦），调用 `openSession({ cwd, sessionFile })` 恢复。
  - **顶部多 Tab 栏**：
    - 支持同时打开并并行操作多个会话 Tab，每个 Tab 显示状态点（运行中琥珀呼吸点 / 空闲绿点）、标题、工作区简名与关闭按钮（关闭 Tab 默认仅 `unsubscribe` 关闭视图，若为空闲可提供右键或按钮关闭进程，或提供明确的关闭选项）。
    - 右侧提供 `+` 新建会话按钮和 `Ctrl+K` 快捷面板入口。
  - **会话元信息副栏**：极简一行，显示 Provider 徽标（`pi`）、当前 `cwd`、运行状态（空闲 / 执行中 / 压缩中 / 自动重试中）。
  - **`Ctrl+K` / `Cmd+K` 快捷命令面板**：支持键盘上下选择与回车，快速搜索切换历史会话、新建会话、切换主题、折叠侧栏。

### R3. 流式对话视图与工具卡片
- 对话区最大阅读宽度约 `820px` 居中，支持自动滚到底部（用户向上滚动查看历史时暂停自动滚动，回到底部时恢复）。
- **消息流组装**：
  - 兼容历史回放（`session_snapshot.messages`）与实时增量事件（`message_start`、`message_delta`、`message_end`、`tool_start`、`tool_update`、`tool_end`、`compaction_start`/`end`、`auto_retry_start`/`end`）。
  - 将 `assistant` 消息中的 `toolCall` 与后续对应的 `toolResult`（按 `toolCallId` 关联）或实时 `tool_start`/`tool_update`/`tool_end` 合并渲染到对应的 Tool Call 卡片内，不要把原始 `toolResult` JSON 杂乱平铺在主对话里。
- **流式 Markdown**：支持 GFM 表格、列表、行内代码、代码块（带语言标签与一键复制按钮）。
- **Thinking 思考折叠块**：默认收起（流式思考中可显示动态提示），点击展开查看完整推理文本。
- **Tool Call 折叠卡片**：
  - `read`：默认折叠，标题展示文件路径（与行号范围若有），展开显示等宽代码内容。
  - `edit`：默认展开（可折叠），优雅渲染行级红/绿 Diff（支持直接解析 tool result 中的 unified diff 文本，或在 args 包含 `oldText`/`newText` 时生成简洁行级 Diff 展示），显示 `+N -M` 变更统计。
  - `bash`：标题展示命令、运行中呼吸点或退出码徽标（`exit 0` 绿 / 非零红），展开展示等宽实时输出流（支持 `tool_update` 增量刷新）。
  - 其他通用工具：统一折叠卡片，标题显示工具名与关键参数摘要，展开展示格式化参数与结果（报错时红框高亮）。
- **系统状态条**：压缩中（`compaction_start`）、自动重试中（`auto_retry_start` 显示重试次数与错误信息）、进程异常退出（`process_exit` 提供一键重新恢复按钮）。

### R4. 高频控制条与输入体验
- **多行自适应输入框**：`Enter` 发送，`Shift+Enter` 换行；自动随内容增高至合理上限。
- **粘贴图片**：监听 `paste` 事件读取剪贴板图片（以及底部图片上传按钮），展示可移除的图片缩略图芯片；发送时转为纯 base64 + `mimeType` 放进 `images` 字段（兼容服务端对非视觉模型的自动落盘兜底）。
- **`@` 工作区文件引用补全**：键入 `@` 后调用 `searchFiles(cwd, query)` 弹出键盘可导航（`↑`/`↓`/`Enter`/`Esc`）的补全浮层，选中后插入引用路径（或芯片并拼入消息）。
- **`/` 斜杠命令补全**：行首键入 `/` 时基于会话 `state.commands`（来自 Pi `get_commands`）以及内置常用命令（如 `/compact`）弹出键盘可导航的补全浮层。
- **底部控制条**：
  - **模型选择器**：基于 `state.availableModels` 展示当前模型，切换后调用 `setModel`。
  - **思考等级切换器**：支持 `off` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`（优先展示常用项并兼容当前值），切换后调用 `setThinkingLevel`。
  - **上下文用量指示器**：根据 `state.contextUsage` 显示进度条与 `tokens / contextWindow`（百分比）；点击可确认并触发手动压缩（`compact`）。
  - **执行状态联动按钮**：
    - 空闲时：显示 **发送** 按钮；
    - 运行中（`isStreaming`）：自动切换为 **插话 (Steer)** 按钮 + 醒目的红色 **停止 (Abort)** 按钮（也可在输入内容后按 Enter 发送 `steer`）。

### R5. 扩展交互承接（`extension_ui_request`）
- `method === "notify"`：渲染右上角自动消失（可手动关闭）的 Toast 通知条，区分 `info` / `warning` / `error` / `success`。
- `method === "confirm"`：在对话流底部/输入区上方弹出高对比交互卡片，提供「确认」与「取消」，点击后回写 `{ id, confirmed: true/false }`。
- `method === "select"`：展示选项列表卡片（支持字符串数组或 `{ label, value, description }`），选择后回写 `{ id, value }`，取消回写 `{ id, cancelled: true }`。
- `method === "input"` / `"editor"`：展示单行或多行输入框卡片（支持 `placeholder` 与 `defaultValue`），提交回写 `{ id, value }`，取消回写 `{ id, cancelled: true }`。

---

## 4. 验收场景与验证命令

请配置 Vitest 单元测试，至少覆盖：
1. 流式事件归约/状态机测试：验证 `message_start` + 多次 `message_delta`（`text_delta` / `thinking_delta`）+ `tool_start`/`tool_update`/`tool_end` + `message_end` 正确合成为 UI 展示结构，以及 `toolCall` 与 `toolResult` 关联渲染。
2. `edit` Diff 辅助函数测试（unified diff 解析与 `oldText`/`newText` 对比生成）。
3. `AgentTransport` 单元/集成测试（mock fetch + mock WebSocket）：验证 token 注入/bootstrap、鉴权头、重连自动 re-subscribe、命令发送与事件回调。

运行验证命令：
```bash
export PATH="/root/.local/bin:/root/.nvm/versions/node/v22.23.5/bin:$PATH"
cd web
pnpm install
pnpm exec tsc --noEmit
pnpm test -- --run
pnpm build
```

---

## 5. 交付报告要求

完成后在当前分支提交一次（注意不要提交 `internal/server/webdist/` 下的构建产物，只提交 `web/` 源码与锁文件），并在最终回复中提供：
1. 改动文件清单；
2. R1–R5 每条规则对应的实现文件与组件/函数位置；
3. 所有自行决定的细节说明；
4. 实际运行的 typecheck、单元测试与 build 输出及产物大小；
5. 引入的前端依赖清单。
