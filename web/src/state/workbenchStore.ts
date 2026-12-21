import { create } from "zustand";
import type {
  BootstrapInfo,
  ExtensionUIResponse,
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
  OpenSessionRequest,
  SessionResponse,
} from "../transport/types";
import {
  applyServerEvent,
  createInitialStreamState,
  prependOlderMessages,
  type SessionStreamState,
} from "./streamState";
import { setThemePersistHandler, useThemeStore } from "./themeStore";
import { basename, makeId } from "../lib/format";

export interface TabInfo {
  sessionId: string;
  cwd: string;
  title: string;
  sessionFile?: string;
  provider?: string;
  envId?: string;
  envLabel?: string;
  historyId?: string;
}

export type ToastLevel = "info" | "warning" | "error" | "success" | string;

export interface ToastItem {
  id: string;
  level: ToastLevel;
  message: string;
  title?: string;
}

export interface OpeningSessionInfo {
  title: string;
  cwd: string;
  envLabel?: string;
}

export interface WorkbenchState {
  transport: AgentTransport | null;
  connection: ConnectionStatus;
  bootstrap: BootstrapInfo | null;
  initializing: boolean;

  tabs: TabInfo[];
  activeTabId: string | null;
  openingSession: OpeningSessionInfo | null;
  sessions: Record<string, SessionStreamState>;

  history: HistorySessionSummary[];
  historyGroups: HistoryProjectGroup[];
  historyLoading: boolean;
  loadingHistoryGroups: Record<string, boolean>;

  sidebarCollapsed: boolean;
  sidebarWidth: number;
  sidebarResizing: boolean;
  collapsedProjects: Record<string, boolean>;
  workspacePickerOpen: boolean;
  commandPaletteOpen: boolean;
  toasts: ToastItem[];

  init: (transport: AgentTransport) => Promise<void>;
  refreshHistory: () => Promise<void>;
  loadMoreProjectHistory: (groupKey: string, limit?: number) => Promise<void>;
  openHistorySession: (summary: HistorySessionSummary) => Promise<void>;
  openNewSession: (
    cwd: string,
    opts?: Omit<OpenSessionRequest, "cwd">,
  ) => Promise<void>;
  openProjectDir: (cwd: string, envId?: string) => Promise<void>;
  setActiveTab: (sessionId: string) => void;
  closeTab: (sessionId: string, options?: { terminate?: boolean }) => Promise<void>;
  terminateSession: (sessionId: string) => Promise<void>;
  recoverSession: (sessionId: string) => Promise<void>;
  loadOlderMessages: (
    sessionId: string,
    opts?: { fromIndex?: number; limit?: number },
  ) => Promise<boolean>;

  sendMessage: (
    sessionId: string,
    message: string,
    images?: ImageAttachment[],
  ) => void;
  steer: (
    sessionId: string,
    message: string,
    images?: ImageAttachment[],
  ) => void;
  abort: (sessionId: string) => void;
  compact: (sessionId: string, customInstructions?: string) => void;
  setModel: (sessionId: string, provider: string, modelId: string) => void;
  setThinkingLevel: (sessionId: string, level: ThinkingLevel) => void;
  respondExtensionUI: (
    sessionId: string,
    response: ExtensionUIResponse,
  ) => void;

  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  setSidebarWidth: (width: number) => void;
  commitSidebarWidth: () => void;
  setSidebarResizing: (resizing: boolean) => void;
  toggleProjectCollapsed: (groupKey: string) => void;
  persistPreferences: (patch: Partial<UserPreferences>) => Promise<void>;
  setWorkspacePickerOpen: (open: boolean) => void;
  setCommandPaletteOpen: (open: boolean) => void;

  addToast: (level: ToastLevel, message: string, title?: string) => void;
  dismissToast: (id: string) => void;
  handleServerEvent: (event: ServerEvent) => void;
}

let detachTransport: (() => void) | null = null;
let openSessionSeq = 0;
let historyRefreshTimer: ReturnType<typeof setTimeout> | null = null;

function compactPromptTitle(raw: string): string {
  const firstLine =
    raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .find(Boolean) ?? "";
  if (firstLine.length <= 64) return firstLine;
  return `${firstLine.slice(0, 64)}…`;
}

function matchesHistoryItem(
  item: HistorySessionSummary,
  tab: TabInfo,
  sessionFile?: string,
): boolean {
  const sf = sessionFile || tab.sessionFile;
  if (sf && item.sessionFile) return item.sessionFile === sf;
  if (tab.historyId && item.id) {
    return item.id === tab.historyId && item.cwd === tab.cwd;
  }
  return item.id === tab.sessionId && item.cwd === tab.cwd;
}

function upsertOptimisticHistorySession(
  groups: HistoryProjectGroup[],
  tab: TabInfo,
  opts: {
    title?: string;
    sessionFile?: string;
    isRunning: boolean;
    nowIso: string;
  },
): HistoryProjectGroup[] {
  const gKey = projectGroupKey(tab.envId, tab.cwd);
  const resolvedFile = opts.sessionFile || tab.sessionFile || "";
  const resolvedTitle = opts.title || tab.title || basename(tab.cwd);
  const summary: HistorySessionSummary = {
    id: tab.historyId || tab.sessionId,
    provider: tab.provider || "pi",
    envId: tab.envId,
    envLabel: tab.envLabel,
    sessionFile: resolvedFile,
    cwd: tab.cwd,
    title: resolvedTitle,
    lastActivityAt: opts.nowIso,
    isActive: true,
    isRunning: opts.isRunning,
  };

  let foundGroup = false;
  const nextGroups = groups.map((g) => {
    if (projectGroupKey(g.envId, g.cwd) !== gKey) return g;
    foundGroup = true;
    const existingIdx = g.sessions.findIndex((item) =>
      matchesHistoryItem(item, tab, resolvedFile),
    );
    if (existingIdx >= 0) {
      const existing = g.sessions[existingIdx];
      const updated: HistorySessionSummary = {
        ...existing,
        sessionFile: resolvedFile || existing.sessionFile,
        title: existing.title || resolvedTitle,
        lastActivityAt: opts.nowIso,
        isActive: true,
        isRunning: opts.isRunning,
      };
      const rest = g.sessions.filter((_, i) => i !== existingIdx);
      return {
        ...g,
        lastActivityAt: opts.nowIso,
        sessions: [updated, ...rest],
      };
    }
    return {
      ...g,
      lastActivityAt: opts.nowIso,
      totalCount: g.totalCount + 1,
      sessions: [summary, ...g.sessions],
    };
  });

  if (!foundGroup) {
    const newGroup: HistoryProjectGroup = {
      envId: tab.envId,
      envLabel: tab.envLabel,
      cwd: tab.cwd,
      sessions: [summary],
      totalCount: 1,
      hasMore: false,
      lastActivityAt: opts.nowIso,
    };
    return [newGroup, ...nextGroups];
  }

  return nextGroups;
}

export const DEFAULT_SIDEBAR_WIDTH = 236;
export const MIN_SIDEBAR_WIDTH = 180;
export const MAX_SIDEBAR_WIDTH = 440;
const SIDEBAR_WIDTH_STORAGE_KEY = "pier.sidebarWidth";
const COLLAPSED_PROJECTS_STORAGE_KEY = "pier.collapsedProjects";

function readStoredCollapsedProjects(): Record<string, boolean> {
  try {
    const raw = localStorage.getItem(COLLAPSED_PROJECTS_STORAGE_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const map: Record<string, boolean> = {};
        for (const k of arr) {
          if (typeof k === "string" && k) map[k] = true;
        }
        return map;
      }
    }
  } catch {
    // localStorage unavailable
  }
  return {};
}

function writeStoredCollapsedProjects(map: Record<string, boolean>): string[] {
  const keys = Object.keys(map).filter((k) => map[k]);
  try {
    localStorage.setItem(COLLAPSED_PROJECTS_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    // localStorage unavailable
  }
  return keys;
}

function clampSidebarWidth(width: number): number {
  if (!Number.isFinite(width)) return DEFAULT_SIDEBAR_WIDTH;
  return Math.round(Math.min(MAX_SIDEBAR_WIDTH, Math.max(MIN_SIDEBAR_WIDTH, width)));
}

function loadSidebarWidth(): number {
  try {
    const raw = localStorage.getItem(SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return clampSidebarWidth(parsed);
      }
    }
  } catch {
    // localStorage unavailable
  }
  return DEFAULT_SIDEBAR_WIDTH;
}

export function projectGroupKey(envId: string | undefined, cwd: string): string {
  return `${envId || "local"}::${cwd}`;
}

const DEFAULT_HISTORY_PER_PROJECT = 5;
const LOAD_MORE_PROJECT_LIMIT = 50;

function flattenHistoryGroups(
  groups: HistoryProjectGroup[],
): HistorySessionSummary[] {
  const out: HistorySessionSummary[] = [];
  for (const g of groups) {
    for (const s of g.sessions) {
      out.push(s);
    }
  }
  return out;
}

function groupFlatHistory(
  sessions: HistorySessionSummary[],
): HistoryProjectGroup[] {
  const map = new Map<string, HistoryProjectGroup>();
  const groups: HistoryProjectGroup[] = [];
  for (const session of sessions) {
    const key = projectGroupKey(session.envId, session.cwd);
    let g = map.get(key);
    if (!g) {
      g = {
        envId: session.envId,
        envLabel: session.envLabel,
        cwd: session.cwd,
        sessions: [],
        totalCount: 0,
        hasMore: false,
        lastActivityAt: session.lastActivityAt,
      };
      map.set(key, g);
      groups.push(g);
    }
    g.sessions.push(session);
    g.totalCount++;
  }
  return groups;
}

function errorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === "string" && err) return err;
  return fallback;
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => {
  const addToast = (level: ToastLevel, message: string, title?: string) => {
    if (!message && !title) return;
    const toast: ToastItem = {
      id: makeId("toast"),
      level,
      message: message || title || "",
      title,
    };
    set((state) => ({ toasts: [...state.toasts, toast].slice(-6) }));
  };

  const upsertTab = (
    state: WorkbenchState,
    nextTab: TabInfo,
    response: SessionResponse,
    replaceSessionId?: string,
  ): Partial<WorkbenchState> => {
    const id = nextTab.sessionId;
    let tabs = state.tabs;
    if (replaceSessionId && replaceSessionId !== id) {
      tabs = tabs.filter((tab) => tab.sessionId !== replaceSessionId);
    }
    const existingIndex = tabs.findIndex((tab) => tab.sessionId === id);
    if (existingIndex >= 0) {
      const copy = tabs.slice();
      copy[existingIndex] = { ...copy[existingIndex], ...nextTab };
      tabs = copy;
    } else {
      tabs = [...tabs, nextTab];
    }
    const sessions = { ...state.sessions };
    if (replaceSessionId && replaceSessionId !== id) {
      delete sessions[replaceSessionId];
    }
    sessions[id] = createInitialStreamState(
      id,
      response.state,
      response.messages,
      {
        startIndex: response.startIndex,
        totalMessages: response.totalMessages,
        hasMore: response.hasMore,
        turns: response.turns,
      },
    );
    const activeTabId =
      state.activeTabId === replaceSessionId || state.activeTabId === null
        ? id
        : state.activeTabId;
    return {
      tabs,
      sessions,
      activeTabId: state.activeTabId === replaceSessionId ? id : activeTabId,
    };
  };

  return {
    transport: null,
    connection: "disconnected",
    bootstrap: null,
    initializing: false,
    tabs: [],
    activeTabId: null,
    openingSession: null,
    sessions: {},
    history: [],
    historyGroups: [],
    historyLoading: false,
    loadingHistoryGroups: {},
    sidebarCollapsed: false,
    sidebarWidth: loadSidebarWidth(),
    sidebarResizing: false,
    collapsedProjects: readStoredCollapsedProjects(),
    workspacePickerOpen: false,
    commandPaletteOpen: false,
    toasts: [],

    async init(transport) {
      if (detachTransport) {
        detachTransport();
        detachTransport = null;
      }
      const offEvent = transport.onEvent((event) => {
        get().handleServerEvent(event);
      });
      const offConnection = transport.onConnectionChange((status) => {
        set({ connection: status });
      });
      detachTransport = () => {
        offEvent();
        offConnection();
      };

      set({
        transport,
        connection: transport.getConnectionStatus(),
        initializing: true,
      });
      transport.connect();

      setThemePersistHandler((mode) => {
        void get().persistPreferences({ theme: mode });
      });

      try {
        const bootstrap = await transport.getBootstrap();
        const prefs = bootstrap.preferences;
        const patch: Partial<WorkbenchState> = { bootstrap };
        if (prefs?.theme === "system" || prefs?.theme === "light" || prefs?.theme === "dark") {
          useThemeStore.getState().hydrateMode(prefs.theme);
        }
        if (typeof prefs?.sidebarWidth === "number" && prefs.sidebarWidth > 0) {
          const w = clampSidebarWidth(prefs.sidebarWidth);
          patch.sidebarWidth = w;
          try {
            localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(w));
          } catch {
            // ignore
          }
        }
        if (Array.isArray(prefs?.collapsedProjects)) {
          const map: Record<string, boolean> = {};
          for (const k of prefs.collapsedProjects) {
            if (typeof k === "string" && k) map[k] = true;
          }
          patch.collapsedProjects = map;
          writeStoredCollapsedProjects(map);
        }
        set(patch);
      } catch (err) {
        addToast("error", errorMessage(err, "无法连接 pier Daemon"));
      }

      const historyPromise = get().refreshHistory();

      try {
        const activeSessions = await transport.listActiveSessions();
        for (const active of activeSessions) {
          if (!active || !active.sessionId) continue;
          const existing = get().tabs.find(
            (tab) => tab.sessionId === active.sessionId,
          );
          if (existing) {
            transport.subscribe(active.sessionId);
            continue;
          }
          const tab: TabInfo = {
            sessionId: active.sessionId,
            cwd: active.cwd,
            title: active.title || basename(active.cwd),
            sessionFile: active.sessionFile,
            provider: active.provider,
          };
          set((win) => {
            const updated = upsertTab(win, tab, {
              state: active,
              messages: [],
            });
            return {
              ...updated,
              activeTabId: win.activeTabId ?? active.sessionId,
            };
          });
          transport.subscribe(active.sessionId);
        }
      } catch {
        // Active session discovery is best-effort.
      }

      await historyPromise;
      set({ initializing: false });
    },

    async refreshHistory() {
      const transport = get().transport;
      if (!transport) return;
      set({ historyLoading: true });
      try {
        if (typeof transport.listHistoryGroups === "function") {
          const groups = await transport.listHistoryGroups(
            DEFAULT_HISTORY_PER_PROJECT,
          );
          set({
            historyGroups: groups,
            history: flattenHistoryGroups(groups),
            loadingHistoryGroups: {},
          });
        } else {
          const sessions = await transport.listHistory();
          set({
            history: sessions,
            historyGroups: groupFlatHistory(sessions),
            loadingHistoryGroups: {},
          });
        }
      } catch (err) {
        addToast("error", errorMessage(err, "加载历史会话失败"));
      } finally {
        set({ historyLoading: false });
      }
    },

    async loadMoreProjectHistory(groupKey, limit = LOAD_MORE_PROJECT_LIMIT) {
      const state = get();
      const transport = state.transport;
      if (!transport || typeof transport.listHistoryPage !== "function") return;
      if (state.loadingHistoryGroups[groupKey]) return;

      const target = state.historyGroups.find(
        (g) => projectGroupKey(g.envId, g.cwd) === groupKey,
      );
      if (!target || !target.hasMore) return;

      set((s) => ({
        loadingHistoryGroups: { ...s.loadingHistoryGroups, [groupKey]: true },
      }));
      try {
        const page = await transport.listHistoryPage({
          envId: target.envId,
          cwd: target.cwd,
          offset: target.sessions.length,
          limit,
        });
        set((s) => {
          const nextGroups = s.historyGroups.map((g) => {
            if (projectGroupKey(g.envId, g.cwd) !== groupKey) return g;
            const seen = new Set(
              g.sessions.map((item) => item.sessionFile || item.id),
            );
            const appended = page.sessions.filter(
              (item) => !seen.has(item.sessionFile || item.id),
            );
            const merged = [...g.sessions, ...appended];
            const totalCount = Math.max(page.total, merged.length);
            const hasMore =
              page.hasMore && appended.length > 0 && merged.length < totalCount;
            return {
              ...g,
              sessions: merged,
              totalCount,
              hasMore,
            };
          });
          return {
            historyGroups: nextGroups,
            history: flattenHistoryGroups(nextGroups),
          };
        });
      } catch (err) {
        addToast("error", errorMessage(err, "加载更多历史会话失败"));
      } finally {
        set((s) => {
          const next = { ...s.loadingHistoryGroups };
          delete next[groupKey];
          return { loadingHistoryGroups: next };
        });
      }
    },

    async openHistorySession(summary) {
      const state = get();
      const existing = state.tabs.find(
        (tab) =>
          (summary.sessionFile && tab.sessionFile === summary.sessionFile) ||
          (tab.historyId === summary.id && tab.cwd === summary.cwd),
      );
      if (existing) {
        openSessionSeq += 1;
        set({ activeTabId: existing.sessionId, openingSession: null });
        const existingView = state.sessions[existing.sessionId];
        if (existingView?.processExit) {
          await get().recoverSession(existing.sessionId);
          return;
        }
        state.transport?.subscribe(existing.sessionId, {
          skipSnapshot: true,
          ...(existingView
            ? { knownTotalMessages: existingView.totalMessages }
            : {}),
        });
        return;
      }
      const transport = state.transport;
      if (!transport) return;
      const seq = ++openSessionSeq;
      set({
        openingSession: {
          title: summary.title || basename(summary.cwd),
          cwd: summary.cwd,
          envLabel: summary.envLabel,
        },
      });
      try {
        const res = await transport.openSession({
          provider: summary.provider,
          envId: summary.envId,
          cwd: summary.cwd,
          sessionFile: summary.sessionFile,
          model: summary.model,
          thinkingLevel: summary.thinkingLevel,
        });
        if (seq !== openSessionSeq) return;
        const id = res.state.sessionId;
        const tab: TabInfo = {
          sessionId: id,
          cwd: res.state.cwd || summary.cwd,
          title: res.state.title || summary.title || basename(summary.cwd),
          sessionFile: res.state.sessionFile || summary.sessionFile,
          provider: res.state.provider || summary.provider,
          envId: res.state.envId || summary.envId,
          envLabel: res.state.envLabel || summary.envLabel,
          historyId: summary.id,
        };
        set((win) => ({
          ...upsertTab(win, tab, res),
          activeTabId: id,
          openingSession: null,
        }));
        transport.subscribe(id, {
          skipSnapshot: true,
          knownTotalMessages: res.totalMessages ?? res.messages.length,
        });
        void get().refreshHistory();
      } catch (err) {
        if (seq === openSessionSeq) {
          set({ openingSession: null });
        }
        addToast("error", errorMessage(err, "打开历史会话失败"));
      }
    },

    async openNewSession(cwd, opts) {
      const transport = get().transport;
      if (!transport) return;
      const seq = ++openSessionSeq;
      set({
        openingSession: {
          title: basename(cwd),
          cwd,
        },
      });
      try {
        const res = await transport.openSession({
          provider: "pi",
          ...opts,
          cwd,
        });
        if (seq !== openSessionSeq) return;
        const id = res.state.sessionId;
        const tab: TabInfo = {
          sessionId: id,
          cwd: res.state.cwd || cwd,
          title: res.state.title || basename(cwd),
          sessionFile: res.state.sessionFile,
          provider: res.state.provider,
          envId: res.state.envId || opts?.envId,
          envLabel: res.state.envLabel,
        };
        set((win) => ({
          ...upsertTab(win, tab, res),
          activeTabId: id,
          openingSession: null,
        }));
        transport.subscribe(id, {
          skipSnapshot: true,
          knownTotalMessages: res.totalMessages ?? res.messages.length,
        });
        void get().refreshHistory();
      } catch (err) {
        if (seq === openSessionSeq) {
          set({ openingSession: null });
        }
        addToast("error", errorMessage(err, "创建会话失败"));
        throw err;
      }
    },

    setActiveTab(sessionId) {
      if (get().tabs.some((tab) => tab.sessionId === sessionId)) {
        openSessionSeq += 1;
        set({ activeTabId: sessionId, openingSession: null });
      }
    },

    async closeTab(sessionId, options) {
      const state = get();
      const transport = state.transport;
      const tabs = state.tabs;
      const index = tabs.findIndex((tab) => tab.sessionId === sessionId);
      const closingTab = index >= 0 ? tabs[index] : null;
      transport?.unsubscribe(sessionId);

      if (options?.terminate && transport) {
        try {
          await transport.closeSession(sessionId);
        } catch (err) {
          addToast("error", errorMessage(err, "释放会话进程失败"));
        }
      }

      set((win) => {
        const remaining = win.tabs.filter((tab) => tab.sessionId !== sessionId);
        const sessions = { ...win.sessions };
        delete sessions[sessionId];
        let activeTabId = win.activeTabId;
        if (activeTabId === sessionId) {
          const previous = index > 0 ? tabs[index - 1] : null;
          const next = index >= 0 ? tabs[index + 1] : null;
          const candidate =
            (previous && previous.sessionId !== sessionId
              ? previous.sessionId
              : null) ??
            (next && next.sessionId !== sessionId ? next.sessionId : null) ??
            remaining[remaining.length - 1]?.sessionId ??
            null;
          activeTabId = remaining.some((tab) => tab.sessionId === candidate)
            ? candidate
            : null;
        }
        return { tabs: remaining, sessions, activeTabId };
      });

      if (closingTab && options?.terminate) {
        void get().refreshHistory();
      }
    },

    async terminateSession(sessionId) {
      await get().closeTab(sessionId, { terminate: true });
      addToast("info", "会话进程已释放，历史记录仍保留在磁盘");
    },

    async recoverSession(sessionId) {
      const state = get();
      const transport = state.transport;
      const tab = state.tabs.find((t) => t.sessionId === sessionId);
      const view = state.sessions[sessionId];
      if (!transport || !tab) return;
      const req: OpenSessionRequest = {
        provider: view?.state?.provider ?? tab.provider,
        envId: view?.state?.envId ?? tab.envId,
        cwd: view?.state?.cwd ?? tab.cwd,
        sessionFile: view?.state?.sessionFile ?? tab.sessionFile,
      };
      try {
        const res = await transport.openSession(req);
        const nextId = res.state.sessionId;
        const wasActive = get().activeTabId === sessionId;
        const nextTab: TabInfo = {
          sessionId: nextId,
          cwd: res.state.cwd || tab.cwd,
          title: res.state.title || tab.title || basename(tab.cwd),
          sessionFile: res.state.sessionFile || tab.sessionFile,
          provider: res.state.provider || tab.provider,
          envId: res.state.envId || tab.envId,
          envLabel: res.state.envLabel || tab.envLabel,
          historyId: tab.historyId,
        };
        if (nextId !== sessionId) transport.unsubscribe(sessionId);
        set((win) => {
          const updated = upsertTab(win, nextTab, res, sessionId);
          return {
            ...updated,
            activeTabId: wasActive ? nextId : win.activeTabId,
          };
        });
        transport.subscribe(nextId, {
          skipSnapshot: true,
          knownTotalMessages: res.totalMessages ?? res.messages.length,
        });
        void get().refreshHistory();
      } catch (err) {
        addToast("error", errorMessage(err, "恢复会话失败"));
      }
    },

    async loadOlderMessages(sessionId, opts) {
      const state = get();
      const transport = state.transport;
      const view = state.sessions[sessionId];
      if (!transport || !view || view.loadingMore) return false;
      const targetBefore = view.startIndex;
      if (targetBefore <= 0) return false;
      if (
        opts?.fromIndex !== undefined &&
        opts.fromIndex >= view.startIndex
      ) {
        return true;
      }

      set((win) => {
        const cur = win.sessions[sessionId];
        if (!cur) return win;
        return {
          sessions: {
            ...win.sessions,
            [sessionId]: { ...cur, loadingMore: true },
          },
        };
      });

      try {
        const page = await transport.getSessionMessages(sessionId, {
          before: targetBefore,
          limit: opts?.limit ?? 24,
          fromIndex: opts?.fromIndex,
        });
        set((win) => {
          const cur = win.sessions[sessionId];
          if (!cur) return win;
          return {
            sessions: {
              ...win.sessions,
              [sessionId]: prependOlderMessages(cur, page),
            },
          };
        });
        return true;
      } catch (err) {
        set((win) => {
          const cur = win.sessions[sessionId];
          if (!cur) return win;
          return {
            sessions: {
              ...win.sessions,
              [sessionId]: { ...cur, loadingMore: false },
            },
          };
        });
        addToast("error", errorMessage(err, "加载更早消息失败"));
        return false;
      }
    },

    sendMessage(sessionId, message, images) {
      const transport = get().transport;
      if (!transport) return;
      const state = get();
      const view = state.sessions[sessionId];
      const trimmed = message.trim();
      if (!trimmed && (!images || images.length === 0)) return;

      const compactMatch = /^\/compact(?:\s+([\s\S]*))?$/.exec(trimmed);
      if (compactMatch && (!images || images.length === 0)) {
        transport.compact(sessionId, compactMatch[1]?.trim() || undefined);
        return;
      }

      // Optimistically insert or bump this session in the sidebar project list
      // so newly created sessions appear immediately upon the first prompt.
      const tab = state.tabs.find((t) => t.sessionId === sessionId);
      if (tab) {
        const promptTitle = compactPromptTitle(trimmed);
        const nowIso = new Date().toISOString();
        const isFirstPrompt =
          (view?.messages.length ?? 0) === 0 &&
          (view?.totalMessages ?? 0) === 0;
        const nextTitle =
          isFirstPrompt && promptTitle ? promptTitle : tab.title;
        set((win) => {
          const nextTabs =
            nextTitle && nextTitle !== tab.title
              ? win.tabs.map((t) =>
                  t.sessionId === sessionId ? { ...t, title: nextTitle } : t,
                )
              : win.tabs;
          const nextGroups = upsertOptimisticHistorySession(
            win.historyGroups,
            { ...tab, title: nextTitle },
            {
              title: nextTitle,
              sessionFile: view?.state?.sessionFile || tab.sessionFile,
              isRunning: true,
              nowIso,
            },
          );
          return {
            tabs: nextTabs,
            historyGroups: nextGroups,
            history: flattenHistoryGroups(nextGroups),
          };
        });
      }

      if (view?.state?.isStreaming) {
        transport.steer(sessionId, message, images);
      } else {
        transport.prompt(sessionId, message, images);
      }
    },

    steer(sessionId, message, images) {
      get().transport?.steer(sessionId, message, images);
    },

    abort(sessionId) {
      get().transport?.abort(sessionId);
    },

    compact(sessionId, customInstructions) {
      get().transport?.compact(sessionId, customInstructions);
    },

    setModel(sessionId, provider, modelId) {
      const transport = get().transport;
      if (!transport) return;
      transport.setModel(sessionId, provider, modelId);
      set((state) => {
        const view = state.sessions[sessionId];
        if (!view?.state) return state;
        const available = view.state.availableModels ?? [];
        const model =
          available.find(
            (m) => m.provider === provider && m.id === modelId,
          ) ?? { provider, id: modelId };
        return {
          sessions: {
            ...state.sessions,
            [sessionId]: {
              ...view,
              state: { ...view.state, model },
            },
          },
        };
      });
    },

    setThinkingLevel(sessionId, level) {
      const transport = get().transport;
      if (!transport) return;
      transport.setThinkingLevel(sessionId, level);
      set((state) => {
        const view = state.sessions[sessionId];
        if (!view?.state) return state;
        return {
          sessions: {
            ...state.sessions,
            [sessionId]: {
              ...view,
              state: { ...view.state, thinkingLevel: level },
            },
          },
        };
      });
    },

    respondExtensionUI(sessionId, response) {
      const transport = get().transport;
      if (!transport) return;
      transport.respondExtensionUI(sessionId, response);
      set((state) => {
        const view = state.sessions[sessionId];
        if (!view) return state;
        if (
          view.pendingExtensionUI &&
          view.pendingExtensionUI.id !== response.id &&
          view.state?.pendingExtensionUI &&
          view.state.pendingExtensionUI.id !== response.id
        ) {
          return state;
        }
        return {
          sessions: {
            ...state.sessions,
            [sessionId]: {
              ...view,
              pendingExtensionUI: null,
              state: view.state
                ? { ...view.state, pendingExtensionUI: null }
                : null,
            },
          },
        };
      });
    },

    setSidebarCollapsed(collapsed) {
      set({ sidebarCollapsed: collapsed });
    },

    async openProjectDir(cwd, envId) {
      const transport = get().transport;
      if (!transport) return;
      try {
        await transport.openDirectory(cwd, envId);
      } catch (err) {
        const msg = err instanceof Error ? err.message : "打开目录失败";
        get().addToast("error", msg);
      }
    },

    toggleSidebar() {
      set((state) => ({ sidebarCollapsed: !state.sidebarCollapsed }));
    },

    setSidebarWidth(width) {
      const clamped = clampSidebarWidth(width);
      try {
        localStorage.setItem(SIDEBAR_WIDTH_STORAGE_KEY, String(clamped));
      } catch {
        // localStorage unavailable
      }
      set({ sidebarWidth: clamped });
    },

    commitSidebarWidth() {
      const width = get().sidebarWidth;
      void get().persistPreferences({ sidebarWidth: width });
    },

    setSidebarResizing(resizing) {
      set({ sidebarResizing: resizing });
    },

    toggleProjectCollapsed(groupKey) {
      const cur = get().collapsedProjects;
      const next: Record<string, boolean> = { ...cur };
      if (next[groupKey]) {
        delete next[groupKey];
      } else {
        next[groupKey] = true;
      }
      const keys = writeStoredCollapsedProjects(next);
      set({ collapsedProjects: next });
      void get().persistPreferences({ collapsedProjects: keys });
    },

    async persistPreferences(patch) {
      const transport = get().transport;
      if (!transport || typeof transport.updatePreferences !== "function") return;
      try {
        await transport.updatePreferences(patch);
      } catch {
        // Best-effort disk persistence; local cache remains intact.
      }
    },

    setWorkspacePickerOpen(open) {
      set({ workspacePickerOpen: open });
    },

    setCommandPaletteOpen(open) {
      set({ commandPaletteOpen: open });
    },

    addToast(level, message, title) {
      addToast(level, message, title);
    },

    dismissToast(id) {
      set((state) => ({
        toasts: state.toasts.filter((toast) => toast.id !== id),
      }));
    },

    handleServerEvent(event) {
      if (!event || typeof event.type !== "string") return;
      if (event.type === "pong") return;
      if (event.type === "ack" && event.ok === false) {
        const errMsg = event.error || "命令执行失败";
        addToast("error", errMsg);
        if (
          event.sessionId &&
          /active session not found/i.test(errMsg)
        ) {
          const sid = event.sessionId;
          set((state) => {
            const view = state.sessions[sid];
            if (!view) return state;
            const nextView = applyServerEvent(view, {
              type: "process_exit",
              sessionId: sid,
              error: errMsg,
            });
            return {
              sessions: { ...state.sessions, [sid]: nextView },
            };
          });
        }
        return;
      }
      if (
        event.type === "extension_ui_request" &&
        event.request?.method === "notify"
      ) {
        addToast(
          event.request.level || "info",
          event.request.message || event.request.title || "",
          event.request.title && event.request.message
            ? event.request.title
            : undefined,
        );
        return;
      }

      const sessionId = event.sessionId;
      if (!sessionId) return;

      let shouldScheduleRefresh = false;

      set((state) => {
        const view = state.sessions[sessionId];
        if (!view) return state;
        const nextView = applyServerEvent(view, event);
        const sessions = { ...state.sessions, [sessionId]: nextView };

        const tab = state.tabs.find((t) => t.sessionId === sessionId);
        let tabs = state.tabs;
        const nextTitle = nextView.state?.title;
        const nextSessionFile = nextView.state?.sessionFile;
        const tabNeedsUpdate =
          tab &&
          ((nextTitle && nextTitle !== tab.title) ||
            (nextSessionFile && nextSessionFile !== tab.sessionFile));
        if (tabNeedsUpdate) {
          tabs = state.tabs.map((t) =>
            t.sessionId === sessionId
              ? {
                  ...t,
                  title: nextTitle || t.title,
                  sessionFile: nextSessionFile || t.sessionFile,
                }
              : t,
          );
        }

        const effectiveTab = tab
          ? {
              ...tab,
              title: nextTitle || tab.title,
              sessionFile: nextSessionFile || tab.sessionFile,
            }
          : null;

        let history = state.history;
        let historyGroups = state.historyGroups;
        const affectsHistory =
          event.type === "state_changed" ||
          event.type === "session_snapshot" ||
          event.type === "agent_start" ||
          event.type === "agent_end" ||
          event.type === "agent_settled" ||
          event.type === "process_exit" ||
          event.type === "compaction_start" ||
          event.type === "compaction_end" ||
          event.type === "message_end";

        if (
          event.type === "agent_end" ||
          event.type === "agent_settled" ||
          (event.type === "state_changed" &&
            !!nextSessionFile &&
            nextSessionFile !== tab?.sessionFile)
        ) {
          shouldScheduleRefresh = true;
        }

        if (affectsHistory && (history.length > 0 || historyGroups.length > 0)) {
          const nextStreaming = nextView.state?.isStreaming ?? false;
          const exited = event.type === "process_exit";
          const patchItem = (item: HistorySessionSummary): HistorySessionSummary => {
            const matchesTab =
              effectiveTab &&
              ((effectiveTab.sessionFile &&
                item.sessionFile === effectiveTab.sessionFile) ||
                (effectiveTab.historyId && item.id === effectiveTab.historyId) ||
                (item.id === effectiveTab.sessionId &&
                  item.cwd === effectiveTab.cwd) ||
                (item.cwd === effectiveTab.cwd &&
                  !effectiveTab.sessionFile &&
                  !effectiveTab.historyId));
            if (!matchesTab) return item;
            return {
              ...item,
              sessionFile: effectiveTab.sessionFile || item.sessionFile,
              isActive: !exited,
              isRunning: exited ? false : nextStreaming,
              title: nextView.state?.title || item.title,
            };
          };
          if (history.length > 0) {
            history = history.map(patchItem);
          }
          if (historyGroups.length > 0) {
            historyGroups = historyGroups.map((g) => ({
              ...g,
              sessions: g.sessions.map(patchItem),
            }));
          }
        }

        return { sessions, tabs, history, historyGroups };
      });

      if (shouldScheduleRefresh && get().transport) {
        if (historyRefreshTimer) clearTimeout(historyRefreshTimer);
        historyRefreshTimer = setTimeout(() => {
          historyRefreshTimer = null;
          void get().refreshHistory();
        }, 250);
      }
    },
  };
});

export function resetWorkbenchStore(): void {
  if (detachTransport) {
    detachTransport();
    detachTransport = null;
  }
  setThemePersistHandler(null);
  if (historyRefreshTimer) {
    clearTimeout(historyRefreshTimer);
    historyRefreshTimer = null;
  }
  useWorkbenchStore.setState({
    transport: null,
    connection: "disconnected",
    bootstrap: null,
    initializing: false,
    tabs: [],
    activeTabId: null,
    openingSession: null,
    sessions: {},
    history: [],
    historyGroups: [],
    historyLoading: false,
    loadingHistoryGroups: {},
    sidebarCollapsed: false,
    sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
    sidebarResizing: false,
    workspacePickerOpen: false,
    commandPaletteOpen: false,
    toasts: [],
  });
}
