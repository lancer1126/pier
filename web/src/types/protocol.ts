export type ProviderID = string;

export type ThinkingLevel =
  | "off"
  | "minimal"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface ModelInfo {
  provider: string;
  id: string;
  name?: string;
  reasoning?: boolean;
  contextWindow?: number;
  maxTokens?: number;
  input?: string[];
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
  data: string;
  mimeType: string;
  name?: string;
}

export interface EnvironmentInfo {
  id: string;
  kind: "windows" | "linux" | "wsl" | string;
  label: string;
  distro?: string;
  homeDir?: string;
  available: boolean;
  running?: boolean;
}

export interface HistorySessionSummary {
  id: string;
  provider: ProviderID;
  envId?: string;
  envLabel?: string;
  sessionFile: string;
  cwd: string;
  title: string;
  firstPromptPreview?: string;
  lastPromptPreview?: string;
  model?: string;
  thinkingLevel?: ThinkingLevel;
  lastActivityAt: string;
  isActive: boolean;
  isRunning: boolean;
}

export interface HistoryProjectGroup {
  envId?: string;
  envLabel?: string;
  cwd: string;
  sessions: HistorySessionSummary[];
  totalCount: number;
  hasMore: boolean;
  lastActivityAt: string;
}

export interface HistoryListPage {
  sessions: HistorySessionSummary[];
  total: number;
  hasMore: boolean;
}

export interface ExtensionUIRequest {
  id: string;
  method: "notify" | "confirm" | "select" | "input" | "editor" | string;
  title?: string;
  message?: string;
  level?: "info" | "warning" | "error" | "success" | string;
  options?: Array<
    { label: string; value: string; description?: string } | string
  >;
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

export interface TurnSummary {
  index: number;
  messageIndex: number;
  messageId?: string;
  preview: string;
  replyPreview?: string;
  timestamp?: number;
}

export interface ActiveSessionState {
  sessionId: string;
  provider: ProviderID;
  envId?: string;
  envLabel?: string;
  cwd: string;
  sessionFile?: string;
  title?: string;
  model?: ModelInfo | null;
  thinkingLevel: ThinkingLevel;
  isStreaming: boolean;
  isCompacting: boolean;
  hydrating?: boolean;
  messageCount: number;
  pendingMessageCount: number;
  contextUsage?: ContextUsage | null;
  availableModels?: ModelInfo[];
  commands?: SlashCommand[];
  pendingExtensionUI?: ExtensionUIRequest | null;
}

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "thinking"; thinking: string }
  | { type: "image"; data?: string; mimeType: string; path?: string }
  | { type: "toolCall"; id: string; name: string; arguments: unknown };

export interface MessageUsage {
  input?: number;
  output?: number;
  cacheRead?: number;
  cacheWrite?: number;
  totalTokens?: number;
}

export interface ChatMessage {
  id?: string;
  role: "user" | "assistant" | "toolResult" | "bashExecution" | "custom";
  timestamp?: number;
  content?: ContentPart[];
  provider?: string;
  model?: string;
  usage?: MessageUsage;
  stopReason?: string;
  errorMessage?: string;
  toolCallId?: string;
  toolName?: string;
  result?: unknown;
  isError?: boolean;
  command?: string;
  output?: string;
  exitCode?: number | null;
  cancelled?: boolean;
}

export interface UserPreferences {
  theme?: "system" | "light" | "dark";
  sidebarWidth?: number;
  collapsedProjects?: string[];
}

export interface BootstrapInfo {
  token: string;
  distro: string;
  homeDir: string;
  defaultWorkspaces: string[];
  defaultEnvId?: string;
  environments?: EnvironmentInfo[];
  preferences?: UserPreferences;
}

export interface DirEntry {
  name: string;
  path: string;
  isGit: boolean;
}

export interface DirListing {
  path: string;
  parent: string;
  entries: DirEntry[];
}

/* ------------------------------------------------------------------ */
/* WebSocket frames                                                    */
/* ------------------------------------------------------------------ */

export interface ClientFrameBase {
  reqId?: string;
}

export type ClientFrame =
  | ({
      type: "subscribe";
      sessionId: string;
      skipSnapshot?: boolean;
      knownTotalMessages?: number;
    } & ClientFrameBase)
  | ({ type: "unsubscribe"; sessionId: string } & ClientFrameBase)
  | ({
      type: "prompt";
      sessionId: string;
      message: string;
      images?: ImageAttachment[];
    } & ClientFrameBase)
  | ({
      type: "steer";
      sessionId: string;
      message: string;
      images?: ImageAttachment[];
    } & ClientFrameBase)
  | ({ type: "abort"; sessionId: string } & ClientFrameBase)
  | ({
      type: "compact";
      sessionId: string;
      customInstructions?: string;
    } & ClientFrameBase)
  | ({
      type: "set_model";
      sessionId: string;
      provider: string;
      modelId: string;
    } & ClientFrameBase)
  | ({
      type: "set_thinking_level";
      sessionId: string;
      level: ThinkingLevel;
    } & ClientFrameBase)
  | ({
      type: "extension_ui_response";
      sessionId: string;
      id: string;
      value?: string;
      confirmed?: boolean;
      cancelled?: boolean;
    } & ClientFrameBase)
  | ({ type: "ping" } & ClientFrameBase);

/**
 * Server -> Client event envelope. Known fields are typed; unknown fields are
 * tolerated for forward compatibility.
 */
export interface ServerEvent {
  type: string;
  sessionId?: string;
  reqId?: string;
  ok?: boolean;
  error?: string;
  state?: ActiveSessionState;
  messages?: ChatMessage[];
  startIndex?: number;
  totalMessages?: number;
  hasMore?: boolean;
  turns?: TurnSummary[];
  message?: ChatMessage;
  deltaType?: "text_delta" | "thinking_delta" | "toolcall_delta";
  contentIndex?: number;
  delta?: string;
  toolCallId?: string;
  toolName?: string;
  args?: unknown;
  partialResult?: unknown;
  result?: unknown;
  isError?: boolean;
  reason?: string;
  errorMessage?: string;
  aborted?: boolean;
  attempt?: number;
  maxAttempts?: number;
  delayMs?: number;
  success?: boolean;
  finalError?: string;
  request?: ExtensionUIRequest;
}
