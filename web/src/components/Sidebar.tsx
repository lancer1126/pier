import { useEffect, useMemo, useRef, useState } from "react";
import {
  Copy,
  Folder,
  Monitor,
  Moon,
  MoreVertical,
  Plus,
  Power,
  RefreshCw,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import type { HistorySessionSummary } from "../types/protocol";
import { copyText } from "../lib/clipboard";
import { basename, compactRelativeTime } from "../lib/format";
import { useThemeStore, type ThemeMode } from "../state/themeStore";
import { useWorkbenchStore } from "../state/workbenchStore";
import { useMediaQuery } from "../hooks/useMediaQuery";

const DEFAULT_VISIBLE_SESSIONS = 5;

const THEME_OPTIONS: Array<{ mode: ThemeMode; label: string }> = [
  { mode: "system", label: "跟随系统" },
  { mode: "light", label: "浅色" },
  { mode: "dark", label: "暗色" },
];

interface SessionMenuState {
  key: string;
  session: HistorySessionSummary;
  openTabId: string | null;
  top: number;
  left: number;
}

function groupHistory(
  sessions: HistorySessionSummary[],
): Array<{
  key: string;
  cwd: string;
  envId?: string;
  envLabel?: string;
  sessions: HistorySessionSummary[];
}> {
  const groups: Array<{
    key: string;
    cwd: string;
    envId?: string;
    envLabel?: string;
    sessions: HistorySessionSummary[];
  }> = [];
  const map = new Map<string, HistorySessionSummary[]>();
  for (const session of sessions) {
    const key = `${session.envId || "local"}::${session.cwd}`;
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
      groups.push({
        key,
        cwd: session.cwd,
        envId: session.envId,
        envLabel: session.envLabel,
        sessions: list,
      });
    }
    list.push(session);
  }
  return groups;
}

export function Sidebar() {
  const connection = useWorkbenchStore((s) => s.connection);
  const bootstrap = useWorkbenchStore((s) => s.bootstrap);
  const history = useWorkbenchStore((s) => s.history);
  const historyLoading = useWorkbenchStore((s) => s.historyLoading);
  const tabs = useWorkbenchStore((s) => s.tabs);
  const activeTabId = useWorkbenchStore((s) => s.activeTabId);
  const sidebarCollapsed = useWorkbenchStore((s) => s.sidebarCollapsed);
  const setSidebarCollapsed = useWorkbenchStore((s) => s.setSidebarCollapsed);
  const setWorkspacePickerOpen = useWorkbenchStore(
    (s) => s.setWorkspacePickerOpen,
  );
  const setCommandPaletteOpen = useWorkbenchStore(
    (s) => s.setCommandPaletteOpen,
  );
  const refreshHistory = useWorkbenchStore((s) => s.refreshHistory);
  const openHistorySession = useWorkbenchStore((s) => s.openHistorySession);
  const openNewSession = useWorkbenchStore((s) => s.openNewSession);
  const terminateSession = useWorkbenchStore((s) => s.terminateSession);
  const addToast = useWorkbenchStore((s) => s.addToast);

  const themeMode = useThemeStore((s) => s.mode);
  const setThemeMode = useThemeStore((s) => s.setMode);

  const isMobile = useMediaQuery("(max-width: 767px)");
  const [expandedGroups, setExpandedGroups] = useState<Record<string, boolean>>(
    {},
  );
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [sessionMenu, setSessionMenu] = useState<SessionMenuState | null>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const sessionMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!settingsOpen) return;
    const onDown = (event: MouseEvent) => {
      if (
        settingsRef.current &&
        !settingsRef.current.contains(event.target as Node)
      ) {
        setSettingsOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSettingsOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [settingsOpen]);

  useEffect(() => {
    if (!sessionMenu) return;
    const onDown = (event: MouseEvent) => {
      if (
        sessionMenuRef.current &&
        !sessionMenuRef.current.contains(event.target as Node)
      ) {
        setSessionMenu(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setSessionMenu(null);
    };
    const onScroll = () => setSessionMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScroll);
    };
  }, [sessionMenu]);

  const groups = useMemo(() => groupHistory(history), [history]);
  const activeTab = tabs.find((tab) => tab.sessionId === activeTabId) ?? null;

  const findOpenTabId = (session: HistorySessionSummary): string | null => {
    const match = tabs.find((tab) => {
      if (tab.sessionFile && session.sessionFile) {
        return tab.sessionFile === session.sessionFile;
      }
      if (tab.historyId && session.id) {
        return tab.historyId === session.id && tab.cwd === session.cwd;
      }
      return tab.cwd === session.cwd && tab.title === session.title;
    });
    return match?.sessionId ?? null;
  };

  const isSelectedSession = (session: HistorySessionSummary): boolean => {
    if (!activeTab) return false;
    if (activeTab.sessionFile && session.sessionFile) {
      return activeTab.sessionFile === session.sessionFile;
    }
    if (activeTab.historyId && session.id) {
      return (
        activeTab.historyId === session.id && activeTab.cwd === session.cwd
      );
    }
    return activeTab.cwd === session.cwd && activeTab.title === session.title;
  };

  const connectionDot =
    connection === "connected"
      ? "bg-success"
      : connection === "reconnecting"
        ? "bg-warning animate-breathe"
        : "bg-danger";
  const connectionLabel =
    connection === "connected"
      ? "已连接"
      : connection === "reconnecting"
        ? "重连中"
        : "已断开";

  const footerEnvText = useMemo(() => {
    if (activeTab?.envLabel) {
      return activeTab.envLabel.replace(" · ", ": ");
    }
    const envs = bootstrap?.environments ?? [];
    const defaultEnv =
      envs.find((e) => e.id === bootstrap?.defaultEnvId) ?? envs[0];
    if (defaultEnv?.label) {
      return defaultEnv.label.replace(" · ", ": ");
    }
    if (bootstrap?.distro) {
      return `WSL: ${bootstrap.distro}`;
    }
    return "本机";
  }, [activeTab?.envLabel, bootstrap]);

  const content = (
    <div className="flex h-full w-[236px] flex-col bg-shell select-none">
      {/* Top action buttons */}
      <div className="shrink-0 space-y-1 px-2.5 pb-2 pt-1">
        <button
          type="button"
          onClick={() => {
            setWorkspacePickerOpen(true);
            if (isMobile) setSidebarCollapsed(true);
          }}
          title="新建会话"
          className="flex h-9 w-full items-center gap-2 rounded-[10px] bg-hover/85 px-3 text-[13px] font-medium text-ink transition-colors duration-150 hover:bg-active"
        >
          <Plus className="h-4 w-4 text-muted" />
          <span>新建</span>
        </button>

        <button
          type="button"
          onClick={() => {
            setCommandPaletteOpen(true);
            if (isMobile) setSidebarCollapsed(true);
          }}
          title="搜索会话或命令 (Ctrl+K)"
          className="flex h-8 w-full items-center gap-2 rounded-[10px] px-3 text-[13px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
        >
          <Search className="h-3.5 w-3.5 shrink-0" />
          <span className="flex-1 text-left">搜索</span>
          <kbd className="rounded-md bg-hover/90 px-1.5 py-0.5 font-mono text-[10px] text-faint">
            Ctrl K
          </kbd>
        </button>
      </div>

      {/* Section header */}
      <div className="flex shrink-0 items-center justify-between px-3.5 pb-1 pt-2">
        <span className="text-[11px] font-medium text-faint">项目</span>
        <button
          type="button"
          onClick={() => void refreshHistory()}
          title="刷新会话列表"
          aria-label="刷新会话列表"
          className="flex h-6 w-6 items-center justify-center rounded-full text-faint transition-colors duration-150 hover:bg-hover hover:text-ink"
        >
          <RefreshCw
            className={`h-3 w-3 ${historyLoading ? "animate-spin" : ""}`}
          />
        </button>
      </div>

      {/* Grouped sessions */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
        onScroll={() => {
          if (sessionMenu) setSessionMenu(null);
        }}
      >
        {groups.length === 0 ? (
          <div className="px-2 py-8 text-center text-[11.5px] text-faint">
            {historyLoading ? "加载中…" : "暂无历史会话"}
          </div>
        ) : (
          groups.map((group) => {
            const isExpanded = !!expandedGroups[group.key];
            const hasMore = group.sessions.length > DEFAULT_VISIBLE_SESSIONS;
            const visibleSessions = isExpanded
              ? group.sessions
              : group.sessions.slice(0, DEFAULT_VISIBLE_SESSIONS);
            const hiddenCount = group.sessions.length - visibleSessions.length;

            return (
              <div key={group.key} className="mt-2.5 first:mt-1">
                <div
                  className="group/folder flex h-7 items-center gap-1.5 rounded-[10px] px-2 text-[12px] text-muted transition-colors duration-150 hover:bg-hover/70"
                  title={
                    group.envLabel
                      ? `${group.envLabel} · ${group.cwd}`
                      : group.cwd
                  }
                >
                  <Folder className="h-3.5 w-3.5 shrink-0 text-faint" />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {basename(group.cwd)}
                  </span>
                  {bootstrap?.environments &&
                  bootstrap.environments.length > 1 &&
                  group.envLabel ? (
                    <span className="shrink-0 rounded bg-hover px-1 py-0.5 text-[9.5px] text-faint group-hover/folder:hidden">
                      {group.envLabel.startsWith("WSL") ? "WSL" : "本机"}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      void openNewSession(group.cwd, { envId: group.envId });
                      if (isMobile) setSidebarCollapsed(true);
                    }}
                    title={`在 ${basename(group.cwd)} 新建会话`}
                    aria-label={`在 ${basename(group.cwd)} 新建会话`}
                    className="hidden h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-active hover:text-ink group-hover/folder:flex"
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>

                <div className="mt-0.5 space-y-0.5 pl-1.5">
                  {visibleSessions.map((session) => {
                    const rowKey = `${session.id}-${session.sessionFile}`;
                    const selected = isSelectedSession(session);
                    const menuActive = sessionMenu?.key === rowKey;
                    const openTabId = findOpenTabId(session);

                    return (
                      <div
                        key={rowKey}
                        className={`group/item relative flex h-8 items-center rounded-[10px] transition-colors duration-150 ${
                          selected
                            ? "bg-active font-medium text-ink"
                            : menuActive
                              ? "bg-hover text-ink"
                              : "text-ink/80 hover:bg-hover hover:text-ink"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            void openHistorySession(session);
                            if (isMobile) setSidebarCollapsed(true);
                          }}
                          title={session.title || "未命名会话"}
                          className="flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-left"
                        >
                          {session.isRunning ? (
                            <span
                              className="h-1.5 w-1.5 shrink-0 animate-breathe rounded-full bg-warning"
                              title="运行中"
                            />
                          ) : null}
                          <span className="min-w-0 flex-1 truncate text-[12.5px]">
                            {session.title || "未命名会话"}
                          </span>
                          <span
                            className={`shrink-0 text-[11px] tabular-nums text-faint transition-opacity duration-100 ${
                              menuActive
                                ? "opacity-0"
                                : "group-hover/item:opacity-0"
                            }`}
                          >
                            {compactRelativeTime(session.lastActivityAt)}
                          </span>
                        </button>

                        {/* Hover-revealed fade gradient + action trigger (Antigravity style) */}
                        <div
                          className={`pointer-events-none absolute inset-y-0 right-1 flex items-center pl-6 transition-opacity duration-100 ${
                            selected
                              ? "bg-gradient-to-l from-active via-active/95 to-transparent"
                              : "bg-gradient-to-l from-hover via-hover/95 to-transparent"
                          } ${
                            menuActive
                              ? "opacity-100"
                              : "opacity-0 group-hover/item:opacity-100"
                          }`}
                        >
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              if (menuActive) {
                                setSessionMenu(null);
                                return;
                              }
                              const rect =
                                e.currentTarget.getBoundingClientRect();
                              const menuWidth = 176;
                              const menuHeight = openTabId ? 124 : 88;
                              const left = Math.min(
                                rect.left,
                                window.innerWidth - menuWidth - 8,
                              );
                              const top =
                                rect.bottom + menuHeight + 8 > window.innerHeight
                                  ? Math.max(8, rect.top - menuHeight - 4)
                                  : rect.bottom + 4;
                              setSessionMenu({
                                key: rowKey,
                                session,
                                openTabId,
                                top,
                                left,
                              });
                            }}
                            title="更多操作"
                            aria-label="更多操作"
                            className="pointer-events-auto flex h-6 w-6 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-active hover:text-ink"
                          >
                            <MoreVertical className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {hasMore ? (
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedGroups((prev) => ({
                          ...prev,
                          [group.key]: !prev[group.key],
                        }))
                      }
                      className="flex h-7 w-full items-center rounded-[10px] px-2.5 text-left text-[11.5px] text-faint transition-colors duration-150 hover:bg-hover hover:text-ink"
                    >
                      {isExpanded ? "收起" : `展开其余 ${hiddenCount} 条`}
                    </button>
                  ) : null}
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Bottom footer: Settings + Environment */}
      <div
        ref={settingsRef}
        className="relative flex h-10 shrink-0 items-center justify-between px-2.5 text-[11.5px] text-muted"
      >
        <button
          type="button"
          onClick={() => setSettingsOpen((v) => !v)}
          className={`flex h-7 items-center gap-1.5 rounded-full px-2.5 text-muted transition-colors duration-150 hover:bg-hover hover:text-ink ${
            settingsOpen ? "bg-hover text-ink" : ""
          }`}
        >
          <Settings className="h-3.5 w-3.5" />
          <span>设置</span>
        </button>

        <div
          className="flex min-w-0 items-center gap-1.5 pr-1"
          title={`服务状态：${connectionLabel} · ${footerEnvText}`}
        >
          {connection !== "connected" ? (
            <span
              className={`h-1.5 w-1.5 shrink-0 rounded-full ${connectionDot}`}
            />
          ) : null}
          <span className="truncate text-[11px] text-muted">
            {footerEnvText}
          </span>
        </div>

        {settingsOpen ? (
          <div className="absolute bottom-full left-2.5 right-2.5 z-50 mb-1.5 overflow-hidden rounded-xl border border-line bg-canvas p-2 shadow-pop">
            <div className="px-1.5 py-1 text-[10.5px] font-medium text-faint">
              外观主题
            </div>
            <div className="grid grid-cols-3 gap-1 pb-1.5">
              {THEME_OPTIONS.map((opt) => {
                const active = themeMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() => setThemeMode(opt.mode)}
                    className={`flex items-center justify-center gap-1 rounded-full py-1.5 text-[11px] transition-colors duration-150 ${
                      active
                        ? "bg-active font-medium text-ink"
                        : "text-muted hover:bg-hover hover:text-ink"
                    }`}
                  >
                    {opt.mode === "light" ? (
                      <Sun className="h-3 w-3" />
                    ) : opt.mode === "dark" ? (
                      <Moon className="h-3 w-3" />
                    ) : (
                      <Monitor className="h-3 w-3" />
                    )}
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="my-1 h-px bg-line" />

            <div className="flex items-center justify-between px-1.5 py-1 text-[11px]">
              <span className="text-faint">连接状态</span>
              <span className="flex items-center gap-1.5 text-ink">
                <span className={`h-1.5 w-1.5 rounded-full ${connectionDot}`} />
                {connectionLabel}
              </span>
            </div>

            {bootstrap?.environments && bootstrap.environments.length > 0 ? (
              <div className="mt-1 space-y-1 border-t border-line/70 px-1.5 pt-1.5">
                <div className="text-[10.5px] font-medium text-faint">
                  已发现环境
                </div>
                {bootstrap.environments.map((env) => (
                  <div
                    key={env.id}
                    className="flex items-center justify-between text-[11px] text-muted"
                  >
                    <span className="truncate">{env.label}</span>
                    <span className="shrink-0 text-[10px] text-faint">
                      {env.running ? "就绪" : env.available ? "按需启动" : "不可用"}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* Floating session context menu */}
      {sessionMenu ? (
        <div
          ref={sessionMenuRef}
          style={{ top: sessionMenu.top, left: sessionMenu.left }}
          className="fixed z-50 w-44 overflow-hidden rounded-xl border border-line bg-canvas p-1 shadow-pop"
        >
          <button
            type="button"
            onClick={() => {
              const { cwd, envId } = sessionMenu.session;
              setSessionMenu(null);
              void openNewSession(cwd, { envId });
              if (isMobile) setSidebarCollapsed(true);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink/85 transition-colors duration-150 hover:bg-hover hover:text-ink"
          >
            <Plus className="h-3.5 w-3.5 text-muted" />
            在此项目新建
          </button>
          <button
            type="button"
            onClick={async () => {
              const cwd = sessionMenu.session.cwd;
              setSessionMenu(null);
              const ok = await copyText(cwd);
              if (ok) addToast("info", `已复制路径：${cwd}`);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink/85 transition-colors duration-150 hover:bg-hover hover:text-ink"
          >
            <Copy className="h-3.5 w-3.5 text-muted" />
            复制目录路径
          </button>
          {sessionMenu.openTabId ? (
            <button
              type="button"
              onClick={() => {
                const sid = sessionMenu.openTabId;
                setSessionMenu(null);
                if (!sid) return;
                const ok =
                  typeof window === "undefined" ||
                  typeof window.confirm !== "function" ||
                  window.confirm(
                    "关闭并释放该会话的 Agent 进程？历史记录仍会保留在磁盘。",
                  );
                if (ok) void terminateSession(sid);
              }}
              className="mt-0.5 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-muted transition-colors duration-150 hover:bg-danger/10 hover:text-danger"
            >
              <Power className="h-3.5 w-3.5" />
              释放会话进程
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );

  if (isMobile) {
    return (
      <>
        {!sidebarCollapsed ? (
          <div
            className="fixed inset-0 z-30 bg-black/30 backdrop-blur-[1px]"
            onClick={() => setSidebarCollapsed(true)}
          />
        ) : null}
        <aside
          className={`fixed inset-y-0 left-0 z-40 flex shadow-pop transition-transform duration-200 ${
            sidebarCollapsed ? "-translate-x-full" : "translate-x-0"
          }`}
        >
          {content}
        </aside>
      </>
    );
  }

  return (
    <aside
      className={`flex h-full shrink-0 overflow-hidden transition-[width] duration-200 ${
        sidebarCollapsed ? "w-0" : "w-[236px]"
      }`}
    >
      {content}
    </aside>
  );
}
