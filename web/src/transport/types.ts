import type {
  ActiveSessionState,
  BootstrapInfo,
  ChatMessage,
  ClientFrame,
  DirListing,
  ExtensionUIResponse,
  HistoryListPage,
  HistoryProjectGroup,
  HistorySessionSummary,
  ImageAttachment,
  ServerEvent,
  ThinkingLevel,
  TurnSummary,
  UserPreferences,
} from "../types/protocol";

export type ConnectionStatus = "connected" | "reconnecting" | "disconnected";

export interface OpenSessionRequest {
  provider?: string;
  envId?: string;
  cwd: string;
  sessionFile?: string;
  model?: string;
  thinkingLevel?: ThinkingLevel | string;
}

export interface SessionResponse {
  state: ActiveSessionState;
  messages: ChatMessage[];
  startIndex?: number;
  totalMessages?: number;
  hasMore?: boolean;
  turns?: TurnSummary[];
}

export interface SessionMessagesPage {
  messages: ChatMessage[];
  startIndex: number;
  endIndex: number;
  totalMessages: number;
  hasMore: boolean;
  turns?: TurnSummary[];
}

export interface GetSessionMessagesOptions {
  before?: number;
  limit?: number;
  fromIndex?: number;
}

/**
 * Thin transport boundary. UI components and state only ever talk to this
 * interface, never to `fetch`, `WebSocket` or desktop IPC directly.
 */
export interface AgentTransport {
  connect(): void;
  dispose(): void;
  getConnectionStatus(): ConnectionStatus;

  getBootstrap(): Promise<BootstrapInfo>;
  updatePreferences?(
    patch: Partial<UserPreferences>,
  ): Promise<UserPreferences>;
  listHistory(
    cwd?: string,
    limit?: number,
    envId?: string,
  ): Promise<HistorySessionSummary[]>;
  listHistoryPage(opts?: {
    cwd?: string;
    envId?: string;
    offset?: number;
    limit?: number;
  }): Promise<HistoryListPage>;
  listHistoryGroups(
    perProject?: number,
    envId?: string,
  ): Promise<HistoryProjectGroup[]>;
  searchHistory(
    q: string,
    opts?: {
      cwd?: string;
      envId?: string;
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<HistorySessionSummary[]>;
  listActiveSessions(): Promise<ActiveSessionState[]>;
  openSession(req: OpenSessionRequest): Promise<SessionResponse>;
  getSession(id: string): Promise<SessionResponse>;
  getSessionMessages(
    id: string,
    opts?: GetSessionMessagesOptions,
  ): Promise<SessionMessagesPage>;
  closeSession(id: string): Promise<void>;
  listDirs(path?: string, envId?: string): Promise<DirListing>;
  openDirectory(path: string, envId?: string): Promise<void>;
  searchFiles(
    cwd: string,
    q: string,
    limit?: number,
    envId?: string,
  ): Promise<string[]>;

  subscribe(
    sessionId: string,
    opts?: { skipSnapshot?: boolean; knownTotalMessages?: number },
  ): void;
  unsubscribe(sessionId: string): void;
  sendCommand(command: ClientFrame): void;

  prompt(sessionId: string, message: string, images?: ImageAttachment[]): void;
  steer(sessionId: string, message: string, images?: ImageAttachment[]): void;
  abort(sessionId: string): void;
  compact(sessionId: string, customInstructions?: string): void;
  setModel(sessionId: string, provider: string, modelId: string): void;
  setThinkingLevel(sessionId: string, level: ThinkingLevel): void;
  respondExtensionUI(
    sessionId: string,
    response: ExtensionUIResponse,
  ): void;

  onEvent(handler: (event: ServerEvent) => void): () => void;
  onConnectionChange(
    handler: (status: ConnectionStatus) => void,
  ): () => void;
}
