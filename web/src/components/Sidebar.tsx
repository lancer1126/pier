import { useMemo, useState } from "react";
import {
  Folder,
  Monitor,
  Moon,
  PanelLeftClose,
  Plus,
  RefreshCw,
  Search,
  Sun,
  Waypoints,
} from "lucide-react";
import type { HistorySessionSummary } from "../types/protocol";
import { basename, relativeTime } from "../lib/format";
import {
  themeModeLabel,
  useThemeStore,
  type ThemeMode,
} from "../state/themeStore";
import { useWorkbenchStore } from "../state/workbenchStore";
import { useMediaQuery } from "../hooks/useMediaQuery";

function ThemeIcon({ mode }: { mode: ThemeMode }) {
  if (mode === "dark") return <Moon className="h-3.5 w-3.5" />;
  if (mode === "light") return <Sun className="h-3.5 w-3.5" />;
  return <Monitor className="h-3.5 w-3.5" />;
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
  const refreshHistory = useWorkbenchStore((s) => s.refreshHistory);
  const openHistorySession = useWorkbenchStore((s) => s.openHistorySession);

  const themeMode = useThemeStore((s) => s.mode);
  const cycleTheme = useThemeStore((s) => s.cycleMode);

  const isMobile = useMediaQuery("(max-width: 767px)");
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return history;
    return history.filter((item) => {
      const haystack = [
        item.title,
        item.cwd,
        item.firstPromptPreview ?? "",
        item.lastPromptPreview ?? "",
        item.model ?? "",
      ]
        .join(" ")
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [history, query]);

  const groups = useMemo(() => groupHistory(filtered), [filtered]);
  const activeTab = tabs.find((tab) => tab.sessionId === activeTabId) ?? null;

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

  const content = (
    <div className="flex h-full w-[260px] flex-col bg-sidebar">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-3.5">
        <div className="flex items-center gap-2">
          <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-accent text-white shadow-soft">
            <Waypoints className="h-4 w-4" />
          </div>
          <div className="flex items-baseline gap-1.5">
            <span className="text-[15px] font-semibold tracking-tight">
              Pier
            </span>
            <span className="text-[10px] text-faint">栈桥</span>
          </div>
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={cycleTheme}
            title={`主题：${themeModeLabel(themeMode)}（点击切换）`}
            aria-label={`主题：${themeModeLabel(themeMode)}`}
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-elevated hover:text-ink"
          >
            <ThemeIcon mode={themeMode} />
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            title="折叠侧边栏"
            aria-label="折叠侧边栏"
            className="flex h-7 w-7 items-center justify-center rounded-md text-muted transition hover:bg-elevated hover:text-ink"
          >
            <PanelLeftClose className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-2 border-b border-line/70 px-3.5 py-2 text-[11px] text-muted">
        <span
          className={`h-1.5 w-1.5 shrink-0 rounded-full ${connectionDot}`}
        />
        <span>{connectionLabel}</span>
        <span className="text-faint">·</span>
        <span className="truncate font-mono text-[10.5px] text-faint">
          {bootstrap?.environments && bootstrap.environments.length > 1
            ? `${bootstrap.environments.length} 个环境就绪`
            : bootstrap?.environments?.[0]?.label ||
              (bootstrap?.distro ? `WSL · ${bootstrap.distro}` : "本机")}
        </span>
      </div>

      <div className="shrink-0 space-y-2.5 px-3 py-3">
        <button
          type="button"
          onClick={() => {
            setWorkspacePickerOpen(true);
            if (isMobile) setSidebarCollapsed(true);
          }}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-xs font-medium text-white shadow-soft transition hover:opacity-90"
        >
          <Plus className="h-3.5 w-3.5" />
          新建会话
        </button>
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-faint" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索历史会话"
            className="h-8 w-full rounded-md border border-line bg-panel pl-8 pr-2.5 text-xs text-ink outline-none placeholder:text-faint focus:border-accent/60"
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center justify-between px-3.5 pb-1 pt-1">
        <span className="text-[10px] font-medium uppercase tracking-wider text-faint">
          历史会话
        </span>
        <button
          type="button"
          onClick={() => void refreshHistory()}
          title="刷新历史会话"
          className="flex h-5 w-5 items-center justify-center rounded text-faint transition hover:bg-elevated hover:text-ink"
        >
          <RefreshCw
            className={`h-3 w-3 ${historyLoading ? "animate-spin" : ""}`}
          />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4">
        {groups.length === 0 ? (
          <div className="px-2 py-6 text-center text-[11px] text-faint">
            {historyLoading
              ? "加载中…"
              : query
                ? "没有匹配的会话"
                : "暂无历史会话"}
          </div>
        ) : (
          groups.map((group) => (
            <div key={group.key} className="mt-2">
              <div
                className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-muted"
                title={
                  group.envLabel ? `${group.envLabel} · ${group.cwd}` : group.cwd
                }
              >
                <Folder className="h-3 w-3 shrink-0 text-faint" />
                <span className="truncate font-medium">
                  {basename(group.cwd)}
                </span>
                {bootstrap?.environments &&
                bootstrap.environments.length > 1 &&
                group.envLabel ? (
                  <span className="shrink-0 rounded bg-elevated px-1 py-0.5 text-[9px] text-faint">
                    {group.envLabel.startsWith("WSL") ? "WSL" : "本机"}
                  </span>
                ) : null}
                <span className="ml-auto shrink-0 text-[10px] text-faint">
                  {group.sessions.length}
                </span>
              </div>
              <div className="space-y-0.5">
                {group.sessions.map((session) => {
                  const selected = !!activeTab && (
                    (!!activeTab.sessionFile &&
                      activeTab.sessionFile === session.sessionFile) ||
                    (activeTab.historyId === session.id) ||
                    (activeTab.cwd === session.cwd &&
                      !activeTab.sessionFile &&
                      activeTab.title === session.title)
                  );
                  return (
                    <button
                      key={`${session.id}-${session.sessionFile}`}
                      type="button"
                      onClick={() => {
                        void openHistorySession(session);
                        if (isMobile) setSidebarCollapsed(true);
                      }}
                      title={session.title}
                      className={`group flex w-full items-start gap-2 rounded-lg border px-2.5 py-1.5 text-left transition ${
                        selected
                          ? "border-line bg-elevated shadow-soft"
                          : "border-transparent hover:bg-elevated/60"
                      }`}
                    >
                      <span className="mt-1.5 flex h-2 w-2 shrink-0 items-center justify-center">
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            session.isRunning
                              ? "animate-breathe bg-warning"
                              : session.isActive
                                ? "bg-success"
                                : "bg-line-strong"
                          }`}
                        />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                          <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium text-ink">
                            {session.title || "未命名会话"}
                          </span>
                          <span className="shrink-0 text-[10px] text-faint">
                            {relativeTime(session.lastActivityAt)}
                          </span>
                        </span>
                        {session.lastPromptPreview ? (
                          <span className="mt-0.5 block truncate text-[11px] text-muted">
                            {session.lastPromptPreview}
                          </span>
                        ) : session.model ? (
                          <span className="mt-0.5 block truncate font-mono text-[10px] text-faint">
                            {session.model}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  if (isMobile) {
    return (
      <>
        {!sidebarCollapsed ? (
          <div
            className="fixed inset-0 z-30 bg-black/35 backdrop-blur-[1px]"
            onClick={() => setSidebarCollapsed(true)}
          />
        ) : null}
        <aside
          className={`fixed inset-y-0 left-0 z-40 flex border-r border-line shadow-pop transition-transform duration-200 ${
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
      className={`flex h-full shrink-0 overflow-hidden border-r border-line transition-[width] duration-200 ${
        sidebarCollapsed ? "w-0 border-r-0" : "w-[260px]"
      }`}
    >
      {content}
    </aside>
  );
}
