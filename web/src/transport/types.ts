import type {
  ActiveSessionState,
  BootstrapInfo,
  ChatMessage,
  ClientFrame,
  DirListing,
  ExtensionUIResponse,
  HistorySessionSummary,
  ImageAttachment,
  ServerEvent,
  ThinkingLevel,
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
  listHistory(
    cwd?: string,
    limit?: number,
    envId?: string,
  ): Promise<HistorySessionSummary[]>;
  listActiveSessions(): Promise<ActiveSessionState[]>;
  openSession(req: OpenSessionRequest): Promise<SessionResponse>;
  getSession(id: string): Promise<SessionResponse>;
  closeSession(id: string): Promise<void>;
  listDirs(path?: string, envId?: string): Promise<DirListing>;
  searchFiles(
    cwd: string,
    q: string,
    limit?: number,
    envId?: string,
  ): Promise<string[]>;

  subscribe(sessionId: string): void;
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
