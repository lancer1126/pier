import type {
  ActiveSessionState,
  BootstrapInfo,
  ClientFrame,
  DirListing,
  EnvironmentInfo,
  ExtensionUIResponse,
  HistoryListPage,
  HistoryProjectGroup,
  HistorySessionSummary,
  ImageAttachment,
  ServerEvent,
  ThinkingLevel,
  UserPreferences,
} from "../types/protocol";
import type {
  AgentTransport,
  ConnectionStatus,
  GetSessionMessagesOptions,
  OpenSessionRequest,
  SessionMessagesPage,
  SessionResponse,
} from "./types";

export interface HttpWsTransportOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  WebSocketImpl?: typeof WebSocket;
  documentRef?: Document;
  pingIntervalMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
}

interface RawBootstrap {
  token?: string;
  distro?: string;
  homeDir?: string;
  defaultWorkspaces?: string[];
  defaultEnvId?: string;
  environments?: EnvironmentInfo[];
  preferences?: UserPreferences;
}

export class HttpWsTransport implements AgentTransport {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly WebSocketImpl: typeof WebSocket;
  private readonly documentRef?: Document;
  private readonly pingIntervalMs: number;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;

  private token: string | null = null;
  private bootstrap: BootstrapInfo | null = null;
  private bootstrapPromise: Promise<BootstrapInfo> | null = null;

  private socket: WebSocket | null = null;
  private socketOpen = false;
  private disposed = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectAttempt = 0;
  private reqSeq = 0;
  private readonly subscriptions = new Set<string>();

  private status: ConnectionStatus = "disconnected";
  private readonly eventHandlers = new Set<(event: ServerEvent) => void>();
  private readonly connectionHandlers = new Set<
    (status: ConnectionStatus) => void
  >();

  constructor(options: HttpWsTransportOptions = {}) {
    this.baseUrl = (
      options.baseUrl ??
      (typeof window !== "undefined" ? window.location.origin : "")
    ).replace(/\/+$/, "");
    this.fetchImpl =
      options.fetchImpl ??
      (typeof fetch !== "undefined" ? fetch.bind(globalThis) : fetch);
    this.WebSocketImpl =
      options.WebSocketImpl ??
      (typeof WebSocket !== "undefined" ? WebSocket : undefined!);
    this.documentRef =
      options.documentRef ??
      (typeof document !== "undefined" ? document : undefined);
    this.pingIntervalMs = options.pingIntervalMs ?? 25_000;
    this.reconnectBaseMs = options.reconnectBaseMs ?? 500;
    this.reconnectMaxMs = options.reconnectMaxMs ?? 5_000;
  }

  /* ----------------------------- lifecycle ---------------------------- */

  connect(): void {
    this.disposed = false;
    if (this.socket) return;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    void this.openSocket();
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.stopKeepalive();
    const ws = this.socket;
    this.socket = null;
    this.socketOpen = false;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
    this.setStatus("disconnected");
  }

  getConnectionStatus(): ConnectionStatus {
    return this.status;
  }

  /* ----------------------------- token/bootstrap ---------------------- */

  private readMetaToken(): string | null {
    const meta = this.documentRef?.querySelector(
      'meta[name="pier-token"]',
    );
    const content = meta?.getAttribute("content")?.trim();
    return content ? content : null;
  }

  private async fetchBootstrapRaw(withAuth: boolean): Promise<RawBootstrap> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (withAuth && this.token) {
      headers.Authorization = `Bearer ${this.token}`;
    }
    const res = await this.fetchImpl(`${this.baseUrl}/api/bootstrap`, {
      method: "GET",
      headers,
    });
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, "获取 bootstrap 失败"));
    }
    return (await res.json()) as RawBootstrap;
  }

  async getBootstrap(): Promise<BootstrapInfo> {
    if (this.bootstrap) return this.bootstrap;
    if (this.bootstrapPromise) return this.bootstrapPromise;

    const promise = (async () => {
      const metaToken = this.readMetaToken();
      if (metaToken) {
        this.token = metaToken;
        try {
          const raw = await this.fetchBootstrapRaw(true);
          const info: BootstrapInfo = {
            token: raw.token || metaToken,
            distro: raw.distro ?? "",
            homeDir: raw.homeDir ?? "",
            defaultWorkspaces: raw.defaultWorkspaces ?? [],
            ...(raw.defaultEnvId !== undefined
              ? { defaultEnvId: raw.defaultEnvId }
              : {}),
            ...(raw.environments !== undefined
              ? { environments: raw.environments }
              : {}),
            ...(raw.preferences !== undefined
              ? { preferences: raw.preferences }
              : {}),
          };
          this.bootstrap = info;
          return info;
        } catch {
          const fallback: BootstrapInfo = {
            token: metaToken,
            distro: "",
            homeDir: "",
            defaultWorkspaces: [],
          };
          this.bootstrap = fallback;
          return fallback;
        }
      }

      const raw = await this.fetchBootstrapRaw(false);
      if (!raw.token) {
        throw new Error("bootstrap 响应缺少 token");
      }
      const info: BootstrapInfo = {
        token: raw.token,
        distro: raw.distro ?? "",
        homeDir: raw.homeDir ?? "",
        defaultWorkspaces: raw.defaultWorkspaces ?? [],
        ...(raw.defaultEnvId !== undefined
          ? { defaultEnvId: raw.defaultEnvId }
          : {}),
        ...(raw.environments !== undefined
          ? { environments: raw.environments }
          : {}),
        ...(raw.preferences !== undefined
          ? { preferences: raw.preferences }
          : {}),
      };
      this.token = info.token;
      this.bootstrap = info;
      return info;
    })();

    this.bootstrapPromise = promise;
    try {
      return await promise;
    } catch (err) {
      this.bootstrapPromise = null;
      throw err;
    }
  }

  private async ensureToken(): Promise<string> {
    if (this.token) return this.token;
    const metaToken = this.readMetaToken();
    if (metaToken) {
      this.token = metaToken;
      return metaToken;
    }
    const info = await this.getBootstrap();
    return info.token;
  }

  private async apiGet<T>(path: string): Promise<T> {
    return this.apiRequest<T>(path, { method: "GET" });
  }

  private async apiRequest<T>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> {
    const token = await this.ensureToken();
    const headers: Record<string, string> = {
      Accept: "application/json",
      Authorization: `Bearer ${token}`,
      ...(init.headers as Record<string, string> | undefined),
    };
    if (init.body && !headers["Content-Type"]) {
      headers["Content-Type"] = "application/json";
    }
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
    if (!res.ok) {
      throw new Error(await readErrorMessage(res, `请求失败 (${res.status})`));
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  /* ----------------------------- REST API ----------------------------- */

  async listHistory(
    cwd?: string,
    limit = 100,
    envId?: string,
  ): Promise<HistorySessionSummary[]> {
    const page = await this.listHistoryPage({ cwd, limit, envId });
    return page.sessions;
  }

  async listHistoryPage(opts?: {
    cwd?: string;
    envId?: string;
    offset?: number;
    limit?: number;
  }): Promise<HistoryListPage> {
    const params = new URLSearchParams();
    if (opts?.envId) params.set("envId", opts.envId);
    if (opts?.cwd) params.set("cwd", opts.cwd);
    if (opts?.offset && opts.offset > 0) {
      params.set("offset", String(opts.offset));
    }
    if (opts?.limit && opts.limit > 0) {
      params.set("limit", String(opts.limit));
    }
    const qs = params.toString();
    const data = await this.apiGet<{
      sessions?: HistorySessionSummary[];
      total?: number;
      hasMore?: boolean;
    }>(`/api/sessions/history${qs ? `?${qs}` : ""}`);
    const sessions = data.sessions ?? [];
    const total = typeof data.total === "number" ? data.total : sessions.length;
    const hasMore =
      typeof data.hasMore === "boolean"
        ? data.hasMore
        : (opts?.offset ?? 0) + sessions.length < total;
    return { sessions, total, hasMore };
  }

  async listHistoryGroups(
    perProject = 5,
    envId?: string,
  ): Promise<HistoryProjectGroup[]> {
    const params = new URLSearchParams();
    if (envId) params.set("envId", envId);
    if (perProject > 0) params.set("perProject", String(perProject));
    const qs = params.toString();
    const data = await this.apiGet<{ groups?: HistoryProjectGroup[] }>(
      `/api/sessions/history/groups${qs ? `?${qs}` : ""}`,
    );
    return data.groups ?? [];
  }

  async searchHistory(
    q: string,
    opts?: {
      cwd?: string;
      envId?: string;
      limit?: number;
      signal?: AbortSignal;
    },
  ): Promise<HistorySessionSummary[]> {
    const trimmed = q.trim();
    if (!trimmed) return [];
    const params = new URLSearchParams();
    params.set("q", trimmed);
    if (opts?.envId) params.set("envId", opts.envId);
    if (opts?.cwd) params.set("cwd", opts.cwd);
    if (opts?.limit && opts.limit > 0) params.set("limit", String(opts.limit));
    const data = await this.apiRequest<{ sessions?: HistorySessionSummary[] }>(
      `/api/sessions/history/search?${params.toString()}`,
      { method: "GET", signal: opts?.signal },
    );
    return data.sessions ?? [];
  }

  async listActiveSessions(): Promise<ActiveSessionState[]> {
    const data = await this.apiGet<{ sessions?: ActiveSessionState[] }>(
      "/api/sessions/active",
    );
    return data.sessions ?? [];
  }

  async openSession(req: OpenSessionRequest): Promise<SessionResponse> {
    return this.apiRequest<SessionResponse>("/api/sessions/open", {
      method: "POST",
      body: JSON.stringify(req),
    });
  }

  async getSession(id: string): Promise<SessionResponse> {
    return this.apiGet<SessionResponse>(
      `/api/sessions/${encodeURIComponent(id)}`,
    );
  }

  async getSessionMessages(
    id: string,
    opts?: GetSessionMessagesOptions,
  ): Promise<SessionMessagesPage> {
    const params = new URLSearchParams();
    if (opts?.before !== undefined && opts.before >= 0) {
      params.set("before", String(opts.before));
    }
    if (opts?.limit !== undefined && opts.limit > 0) {
      params.set("limit", String(opts.limit));
    }
    if (opts?.fromIndex !== undefined && opts.fromIndex >= 0) {
      params.set("fromIndex", String(opts.fromIndex));
    }
    const qs = params.toString();
    return this.apiGet<SessionMessagesPage>(
      `/api/sessions/${encodeURIComponent(id)}/messages${qs ? `?${qs}` : ""}`,
    );
  }

  async closeSession(id: string): Promise<void> {
    await this.apiRequest<{ ok: boolean }>(
      `/api/sessions/${encodeURIComponent(id)}`,
      { method: "DELETE" },
    );
  }

  async listDirs(path?: string, envId?: string): Promise<DirListing> {
    const params = new URLSearchParams();
    if (envId) params.set("envId", envId);
    if (path) params.set("path", path);
    const qs = params.toString();
    return this.apiGet<DirListing>(
      `/api/workspaces/dirs${qs ? `?${qs}` : ""}`,
    );
  }

  async openDirectory(path: string, envId?: string): Promise<void> {
    await this.apiRequest<{ ok?: boolean }>("/api/workspaces/open", {
      method: "POST",
      body: JSON.stringify({ path, ...(envId ? { envId } : {}) }),
    });
  }

  async updatePreferences(
    patch: Partial<UserPreferences>,
  ): Promise<UserPreferences> {
    return this.apiRequest<UserPreferences>("/api/preferences", {
      method: "PUT",
      body: JSON.stringify(patch),
    });
  }

  async searchFiles(
    cwd: string,
    q: string,
    limit = 30,
    envId?: string,
  ): Promise<string[]> {
    const params = new URLSearchParams();
    if (envId) params.set("envId", envId);
    params.set("cwd", cwd);
    params.set("q", q);
    params.set("limit", String(limit));
    const data = await this.apiGet<{ files?: string[] }>(
      `/api/workspaces/files?${params.toString()}`,
    );
    return data.files ?? [];
  }

  /* ----------------------------- WebSocket ---------------------------- */

  private setStatus(next: ConnectionStatus): void {
    if (this.status === next) return;
    this.status = next;
    for (const handler of this.connectionHandlers) handler(next);
  }

  private wsUrl(token: string): string {
    const wsBase = this.baseUrl
      .replace(/^http:/i, "ws:")
      .replace(/^https:/i, "wss:");
    return `${wsBase}/ws?token=${encodeURIComponent(token)}`;
  }

  private async openSocket(): Promise<void> {
    if (this.disposed) return;
    let token: string;
    try {
      token = await this.ensureToken();
    } catch {
      if (this.disposed) return;
      this.setStatus("disconnected");
      this.scheduleReconnect();
      return;
    }
    if (this.disposed || this.socket) return;

    const ws = new this.WebSocketImpl(this.wsUrl(token));
    this.socket = ws;
    this.setStatus("reconnecting");

    ws.onopen = () => {
      if (this.socket !== ws || this.disposed) return;
      this.socketOpen = true;
      this.reconnectAttempt = 0;
      this.setStatus("connected");
      this.startKeepalive();
      for (const sessionId of this.subscriptions) {
        this.sendRaw(this.withReqId({ type: "subscribe", sessionId }));
      }
    };

    ws.onmessage = (messageEvent: MessageEvent) => {
      if (this.socket !== ws) return;
      this.handleRawMessage(
        typeof messageEvent.data === "string"
          ? messageEvent.data
          : String(messageEvent.data),
      );
    };

    ws.onclose = () => {
      if (this.socket !== ws) return;
      this.socket = null;
      this.socketOpen = false;
      this.stopKeepalive();
      if (this.disposed) return;
      this.setStatus("reconnecting");
      this.scheduleReconnect();
    };

    ws.onerror = () => {
      // `onclose` normally follows; if a mock or exotic runtime does not
      // fire it, the reconnect timer from `onclose` handles recovery.
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer) return;
    const delay = Math.min(
      this.reconnectMaxMs,
      this.reconnectBaseMs * 2 ** this.reconnectAttempt,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      void this.openSocket();
    }, delay);
  }

  private startKeepalive(): void {
    this.stopKeepalive();
    this.keepaliveTimer = setInterval(() => {
      if (this.socketOpen) this.sendRaw({ type: "ping" });
    }, this.pingIntervalMs);
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) {
      clearInterval(this.keepaliveTimer);
      this.keepaliveTimer = null;
    }
  }

  private sendRaw(frame: ClientFrame): boolean {
    if (!this.socketOpen || !this.socket) return false;
    try {
      this.socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }

  private handleRawMessage(raw: string): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== "object") return;
    const event = parsed as ServerEvent;
    if (typeof event.type !== "string") return;
    for (const handler of this.eventHandlers) handler(event);
  }

  private withReqId(frame: ClientFrame): ClientFrame {
    if (frame.type === "ping" || frame.reqId) return frame;
    this.reqSeq += 1;
    return { ...frame, reqId: `req_${this.reqSeq}` };
  }

  /* ----------------------------- commands ----------------------------- */

  subscribe(
    sessionId: string,
    opts?: { skipSnapshot?: boolean; knownTotalMessages?: number },
  ): void {
    // Avoid tearing down and recreating an already-live subscription when switching back to an open tab.
    if (
      opts?.skipSnapshot &&
      this.socketOpen &&
      this.subscriptions.has(sessionId)
    ) {
      return;
    }
    this.subscriptions.add(sessionId);
    this.sendRaw(
      this.withReqId({
        type: "subscribe",
        sessionId,
        ...(opts?.skipSnapshot ? { skipSnapshot: true } : {}),
        ...(opts?.knownTotalMessages !== undefined
          ? { knownTotalMessages: opts.knownTotalMessages }
          : {}),
      }),
    );
  }

  unsubscribe(sessionId: string): void {
    this.subscriptions.delete(sessionId);
    this.sendRaw(this.withReqId({ type: "unsubscribe", sessionId }));
  }

  sendCommand(command: ClientFrame): void {
    if (command.type === "subscribe") this.subscriptions.add(command.sessionId);
    if (command.type === "unsubscribe") {
      this.subscriptions.delete(command.sessionId);
    }
    this.sendRaw(this.withReqId(command));
  }

  prompt(
    sessionId: string,
    message: string,
    images?: ImageAttachment[],
  ): void {
    this.sendCommand({
      type: "prompt",
      sessionId,
      message,
      ...(images && images.length > 0 ? { images } : {}),
    });
  }

  steer(sessionId: string, message: string, images?: ImageAttachment[]): void {
    this.sendCommand({
      type: "steer",
      sessionId,
      message,
      ...(images && images.length > 0 ? { images } : {}),
    });
  }

  abort(sessionId: string): void {
    this.sendCommand({ type: "abort", sessionId });
  }

  compact(sessionId: string, customInstructions?: string): void {
    this.sendCommand({
      type: "compact",
      sessionId,
      ...(customInstructions ? { customInstructions } : {}),
    });
  }

  setModel(sessionId: string, provider: string, modelId: string): void {
    this.sendCommand({ type: "set_model", sessionId, provider, modelId });
  }

  setThinkingLevel(sessionId: string, level: ThinkingLevel): void {
    this.sendCommand({ type: "set_thinking_level", sessionId, level });
  }

  respondExtensionUI(
    sessionId: string,
    response: ExtensionUIResponse,
  ): void {
    this.sendCommand({
      type: "extension_ui_response",
      sessionId,
      id: response.id,
      ...(response.value !== undefined ? { value: response.value } : {}),
      ...(response.confirmed !== undefined
        ? { confirmed: response.confirmed }
        : {}),
      ...(response.cancelled !== undefined
        ? { cancelled: response.cancelled }
        : {}),
    });
  }

  /* ----------------------------- listeners ---------------------------- */

  onEvent(handler: (event: ServerEvent) => void): () => void {
    this.eventHandlers.add(handler);
    return () => {
      this.eventHandlers.delete(handler);
    };
  }

  onConnectionChange(
    handler: (status: ConnectionStatus) => void,
  ): () => void {
    this.connectionHandlers.add(handler);
    return () => {
      this.connectionHandlers.delete(handler);
    };
  }
}

async function readErrorMessage(res: Response, fallback: string): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string };
    if (data && typeof data.error === "string" && data.error) return data.error;
  } catch {
    // response body is not JSON
  }
  return fallback;
}
