import { useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  Clock,
  Copy,
  Folder,
  FolderOpen,
  Monitor,
  Moon,
  MoreVertical,
  Plus,
  Power,
  Search,
  Settings,
  Sun,
} from "lucide-react";
import type { HistorySessionSummary } from "../types/protocol";
import { copyText } from "../lib/clipboard";
import {
  basename,
  compactRelativeTime,
  formatUpdatedAt,
} from "../lib/format";
import { useThemeStore, type ThemeMode } from "../state/themeStore";
import {
  DEFAULT_SIDEBAR_WIDTH,
  projectGroupKey,
  useWorkbenchStore,
} from "../state/workbenchStore";
import { useMediaQuery } from "../hooks/useMediaQuery";
import { RunningBars } from "./RunningBars";
import { SidebarSkeleton } from "./Skeletons";

const DEFAULT_VISIBLE_SESSIONS = 5;
const HOVER_CARD_DELAY = 250;
const HOVER_CARD_WIDTH = 224;
const HOVER_CARD_EST_HEIGHT = 86;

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

interface ProjectMenuState {
  key: string;
  cwd: string;
  envId?: string;
  top: number;
  left: number;
}

interface HoverCardState {
  session: HistorySessionSummary;
  top: number;
  left: number;
}

function ProjectFolderIcon({ active }: { active: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`h-4 w-4 shrink-0 transition-colors duration-150 ${
        active
          ? "text-blue-600/90 dark:text-blue-400"
          : "text-muted/80"
      }`}
    >
      {active ? (
        <path
          d="m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2"
          className="fill-blue-500/20 dark:fill-blue-400/25"
        />
      ) : (
        <path
          d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"
          className="fill-ink/[0.08] dark:fill-ink/[0.12]"
        />
      )}
    </svg>
  );
}

export function Sidebar() {
  const connection = useWorkbenchStore((s) => s.connection);
  const bootstrap = useWorkbenchStore((s) => s.bootstrap);
  const historyGroups = useWorkbenchStore((s) => s.historyGroups);
  const historyLoading = useWorkbenchStore((s) => s.historyLoading);
  const loadingHistoryGroups = useWorkbenchStore((s) => s.loadingHistoryGroups);
  const tabs = useWorkbenchStore((s) => s.tabs);
  const activeTabId = useWorkbenchStore((s) => s.activeTabId);
  const sidebarCollapsed = useWorkbenchStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useWorkbenchStore((s) => s.sidebarWidth);
  const sidebarResizing = useWorkbenchStore((s) => s.sidebarResizing);
  const collapsedProjects = useWorkbenchStore((s) => s.collapsedProjects);
  const setSidebarCollapsed = useWorkbenchStore((s) => s.setSidebarCollapsed);
  const setSidebarWidth = useWorkbenchStore((s) => s.setSidebarWidth);
  const commitSidebarWidth = useWorkbenchStore((s) => s.commitSidebarWidth);
  const setSidebarResizing = useWorkbenchStore((s) => s.setSidebarResizing);
  const toggleProjectCollapsed = useWorkbenchStore(
    (s) => s.toggleProjectCollapsed,
  );
  const setWorkspacePickerOpen = useWorkbenchStore(
    (s) => s.setWorkspacePickerOpen,
  );
  const setCommandPaletteOpen = useWorkbenchStore(
    (s) => s.setCommandPaletteOpen,
  );
  const loadMoreProjectHistory = useWorkbenchStore(
    (s) => s.loadMoreProjectHistory,
  );
  const openHistorySession = useWorkbenchStore((s) => s.openHistorySession);
  const openNewSession = useWorkbenchStore((s) => s.openNewSession);
  const openProjectDir = useWorkbenchStore((s) => s.openProjectDir);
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
  const [projectMenu, setProjectMenu] = useState<ProjectMenuState | null>(null);
  const [hoverCard, setHoverCard] = useState<HoverCardState | null>(null);
  const settingsRef = useRef<HTMLDivElement>(null);
  const sessionMenuRef = useRef<HTMLDivElement>(null);
  const projectMenuRef = useRef<HTMLDivElement>(null);
  const hoverTimerRef = useRef<number | null>(null);

  const hideHoverCard = () => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
      hoverTimerRef.current = null;
    }
    setHoverCard(null);
  };

  const scheduleHoverCard = (
    session: HistorySessionSummary,
    rowEl: HTMLElement,
  ) => {
    if (isMobile || sessionMenu) return;
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current);
    }
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null;
      if (!rowEl.isConnected) return;
      const rect = rowEl.getBoundingClientRect();
      const left = Math.min(
        rect.right + 8,
        window.innerWidth - HOVER_CARD_WIDTH - 8,
      );
      const top = Math.max(
        8,
        Math.min(
          rect.top - 6,
          window.innerHeight - HOVER_CARD_EST_HEIGHT - 8,
        ),
      );
      setHoverCard({ session, top, left });
    }, HOVER_CARD_DELAY);
  };

  useEffect(() => {
    return () => {
      if (hoverTimerRef.current !== null) {
        window.clearTimeout(hoverTimerRef.current);
      }
    };
  }, []);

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

  useEffect(() => {
    if (!projectMenu) return;
    const onDown = (event: MouseEvent) => {
      if (
        projectMenuRef.current &&
        !projectMenuRef.current.contains(event.target as Node)
      ) {
        setProjectMenu(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setProjectMenu(null);
    };
    const onScroll = () => setProjectMenu(null);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onScroll);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onScroll);
    };
  }, [projectMenu]);

  const groups = useMemo(
    () =>
      historyGroups.map((g) => ({
        ...g,
        key: projectGroupKey(g.envId, g.cwd),
      })),
    [historyGroups],
  );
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

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    hideHoverCard();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    setSidebarResizing(true);
    const prevCursor = document.body.style.cursor;
    const prevUserSelect = document.body.style.userSelect;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";

    const onMove = (ev: PointerEvent) => {
      setSidebarWidth(startWidth + (ev.clientX - startX));
    };
    const onUp = () => {
      setSidebarResizing(false);
      commitSidebarWidth();
      document.body.style.cursor = prevCursor;
      document.body.style.userSelect = prevUserSelect;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  const content = (
    <div className="flex h-full w-full flex-col bg-shell select-none">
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
      </div>

      {/* Grouped sessions */}
      <div
        className="min-h-0 flex-1 overflow-y-auto px-2 pb-3"
        onScroll={() => {
          if (sessionMenu) setSessionMenu(null);
          if (projectMenu) setProjectMenu(null);
          hideHoverCard();
        }}
      >
        {groups.length === 0 ? (
          historyLoading ? (
            <SidebarSkeleton />
          ) : (
            <div className="px-2 py-8 text-center text-[11.5px] text-faint">
              暂无历史会话
            </div>
          )
        ) : (
          groups.map((group) => {
            const isProjectCollapsed = !!collapsedProjects[group.key];
            const projectMenuActive = projectMenu?.key === group.key;
            const isActiveProject =
              !!activeTab &&
              activeTab.cwd === group.cwd &&
              (activeTab.envId || "local") === (group.envId || "local");
            const isExpanded = !!expandedGroups[group.key];
            const isLoadingMore = !!loadingHistoryGroups[group.key];
            const visibleSessions = isExpanded
              ? group.sessions
              : group.sessions.slice(0, DEFAULT_VISIBLE_SESSIONS);
            const runningSessions = group.sessions.filter((s) => s.isRunning);
            const sessionsToRender = isProjectCollapsed
              ? runningSessions
              : visibleSessions;
            const totalCount = Math.max(group.totalCount, group.sessions.length);
            const hiddenCount = Math.max(0, totalCount - visibleSessions.length);
            const hasMoreToCollapseOrExpand =
              totalCount > DEFAULT_VISIBLE_SESSIONS || group.hasMore;

            return (
              <div key={group.key} className="mt-1 first:mt-0.5">
                <div
                  role="button"
                  tabIndex={0}
                  aria-expanded={!isProjectCollapsed}
                  onClick={() => {
                    hideHoverCard();
                    toggleProjectCollapsed(group.key);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      hideHoverCard();
                      toggleProjectCollapsed(group.key);
                    }
                  }}
                  className={`group/folder flex h-8 cursor-pointer items-center gap-1.5 rounded-[10px] px-2 text-[13px] transition-colors duration-150 hover:bg-hover/70 hover:text-ink ${
                    projectMenuActive
                      ? "bg-hover/70 text-ink"
                      : isActiveProject
                        ? "text-ink"
                        : "text-muted"
                  }`}
                  title={
                    group.envLabel
                      ? `${group.envLabel} · ${group.cwd}`
                      : group.cwd
                  }
                >
                  <ProjectFolderIcon active={isActiveProject} />
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {basename(group.cwd)}
                  </span>
                  {isProjectCollapsed && !projectMenuActive ? (
                    <span className="shrink-0 text-[10.5px] tabular-nums text-faint group-hover/folder:hidden">
                      {totalCount}
                    </span>
                  ) : null}
                  {!isProjectCollapsed &&
                  !projectMenuActive &&
                  bootstrap?.environments &&
                  bootstrap.environments.length > 1 &&
                  group.envLabel ? (
                    <span className="shrink-0 rounded bg-hover px-1 py-0.5 text-[9.5px] text-faint group-hover/folder:hidden">
                      {group.envLabel.startsWith("WSL")
                        ? "WSL"
                        : group.envLabel.replace(/\s*本机$/, "") || "Local"}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      hideHoverCard();
                      setSessionMenu(null);
                      if (projectMenuActive) {
                        setProjectMenu(null);
                        return;
                      }
                      const rect = e.currentTarget.getBoundingClientRect();
                      const menuWidth = 160;
                      const menuHeight = 84;
                      const left = Math.min(
                        rect.left,
                        window.innerWidth - menuWidth - 8,
                      );
                      const top =
                        rect.bottom + menuHeight + 8 > window.innerHeight
                          ? Math.max(8, rect.top - menuHeight - 4)
                          : rect.bottom + 4;
                      setProjectMenu({
                        key: group.key,
                        cwd: group.cwd,
                        envId: group.envId,
                        top,
                        left,
                      });
                    }}
                    title="项目操作"
                    aria-label="项目操作"
                    className={`${
                      projectMenuActive
                        ? "flex bg-active text-ink"
                        : "hidden text-muted group-hover/folder:flex"
                    } h-5 w-5 shrink-0 items-center justify-center rounded-full transition-colors duration-150 hover:bg-active hover:text-ink`}
                  >
                    <MoreVertical className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      setProjectMenu(null);
                      void openNewSession(group.cwd, { envId: group.envId });
                      if (isMobile) setSidebarCollapsed(true);
                    }}
                    title={`在 ${basename(group.cwd)} 新建会话`}
                    aria-label={`在 ${basename(group.cwd)} 新建会话`}
                    className={`${
                      projectMenuActive ? "flex" : "hidden group-hover/folder:flex"
                    } h-5 w-5 shrink-0 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-active hover:text-ink`}
                  >
                    <Plus className="h-3 w-3" />
                  </button>
                </div>

                {sessionsToRender.length > 0 ||
                (!isProjectCollapsed && hasMoreToCollapseOrExpand) ? (
                <div className="mt-0.5 space-y-0.5 pl-6">
                  {sessionsToRender.map((session) => {
                    const rowKey = `${session.id}-${session.sessionFile}`;
                    const selected = isSelectedSession(session);
                    const menuActive = sessionMenu?.key === rowKey;
                    const openTabId = findOpenTabId(session);

                    return (
                      <div
                        key={rowKey}
                        onMouseEnter={(e) =>
                          scheduleHoverCard(session, e.currentTarget)
                        }
                        onMouseLeave={hideHoverCard}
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
                            hideHoverCard();
                            void openHistorySession(session);
                            if (isMobile) setSidebarCollapsed(true);
                          }}
                          aria-label={session.title || "未命名会话"}
                          className="flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-left"
                        >
                          {session.isRunning ? (
                            <RunningBars className="h-2.5" />
                          ) : null}
                          <span className="min-w-0 flex-1 truncate text-[13px]">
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
                              hideHoverCard();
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
                            aria-label="更多操作"
                            className="pointer-events-auto flex h-6 w-6 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-active hover:text-ink"
                          >
                            <MoreVertical className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })}

                  {!isProjectCollapsed && hasMoreToCollapseOrExpand ? (
                    isExpanded ? (
                      <div className="flex items-center gap-1">
                        {group.hasMore ? (
                          <button
                            type="button"
                            disabled={isLoadingMore}
                            onClick={() =>
                              void loadMoreProjectHistory(group.key)
                            }
                            className="flex h-7 flex-1 items-center rounded-[10px] px-2.5 text-left text-[11.5px] text-faint transition-colors duration-150 hover:bg-hover hover:text-ink disabled:opacity-60"
                          >
                            {isLoadingMore
                              ? "加载中…"
                              : `加载更多（剩余 ${hiddenCount} 条）`}
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() =>
                            setExpandedGroups((prev) => ({
                              ...prev,
                              [group.key]: false,
                            }))
                          }
                          className={`flex h-7 items-center rounded-[10px] px-2.5 text-left text-[11.5px] text-faint transition-colors duration-150 hover:bg-hover hover:text-ink ${
                            group.hasMore ? "shrink-0" : "w-full"
                          }`}
                        >
                          收起
                        </button>
                      </div>
                    ) : (
                      <button
                        type="button"
                        disabled={isLoadingMore}
                        onClick={() => {
                          setExpandedGroups((prev) => ({
                            ...prev,
                            [group.key]: true,
                          }));
                          if (group.hasMore) {
                            void loadMoreProjectHistory(group.key);
                          }
                        }}
                        className="flex h-7 w-full items-center rounded-[10px] px-2.5 text-left text-[11.5px] text-faint transition-colors duration-150 hover:bg-hover hover:text-ink disabled:opacity-60"
                      >
                        {isLoadingMore
                          ? "加载中…"
                          : `展开其余 ${hiddenCount} 条`}
                      </button>
                    )
                  ) : null}
                </div>
                ) : null}
              </div>
            );
          })
        )}
      </div>

      {/* Bottom footer: Settings */}
      <div
        ref={settingsRef}
        className="relative shrink-0 px-2.5 pb-2 pt-1 text-[12.5px] text-muted"
      >
        <button
          type="button"
          onClick={() => setSettingsOpen((v) => !v)}
          className={`flex h-8 w-full items-center gap-2 rounded-[10px] px-3 text-muted transition-colors duration-150 hover:bg-hover hover:text-ink ${
            settingsOpen ? "bg-hover text-ink" : ""
          }`}
        >
          <Settings className="h-3.5 w-3.5 shrink-0" />
          <span>设置</span>
        </button>

        {settingsOpen ? (
          <div className="absolute bottom-full left-2.5 right-2.5 z-50 mb-1.5 overflow-hidden rounded-xl border border-line bg-canvas p-2 shadow-pop">
            <div className="px-1.5 py-1 text-[10.5px] font-medium text-faint">
              外观主题
            </div>
            <div className="mb-1 flex items-center gap-0.5 rounded-lg bg-subtle p-0.5">
              {THEME_OPTIONS.map((opt) => {
                const active = themeMode === opt.mode;
                return (
                  <button
                    key={opt.mode}
                    type="button"
                    onClick={() => setThemeMode(opt.mode)}
                    className={`flex items-center justify-center gap-1 whitespace-nowrap rounded-md px-2 py-1.5 text-[11px] transition-all duration-150 ${
                      opt.mode === "system" ? "flex-[1.35]" : "flex-1"
                    } ${
                      active
                        ? "bg-canvas font-medium text-ink shadow-sm"
                        : "text-muted hover:text-ink"
                    }`}
                  >
                    {opt.mode === "light" ? (
                      <Sun className="h-3 w-3 shrink-0" />
                    ) : opt.mode === "dark" ? (
                      <Moon className="h-3 w-3 shrink-0" />
                    ) : (
                      <Monitor className="h-3 w-3 shrink-0" />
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

      {/* Session hover info card (replaces native title tooltip) */}
      {hoverCard
        ? createPortal(
            <div
              role="tooltip"
              style={{
                top: hoverCard.top,
                left: hoverCard.left,
                width: HOVER_CARD_WIDTH,
              }}
              className="pointer-events-none fixed z-50 rounded-xl border border-line bg-canvas px-3 py-2.5 shadow-pop"
            >
              <div className="line-clamp-2 break-words text-[13px] font-medium leading-[18px] text-ink">
                {hoverCard.session.title || "未命名会话"}
              </div>
              <div className="mt-2 flex items-center gap-1.5 text-[11.5px] text-muted">
                <Folder className="h-3 w-3 shrink-0 text-muted" />
                <span className="truncate">
                  {basename(hoverCard.session.cwd)}
                </span>
              </div>
              <div className="mt-1 flex items-center gap-1.5 text-[11.5px] text-muted">
                <Clock className="h-3 w-3 shrink-0 text-muted" />
                <span className="truncate">
                  {formatUpdatedAt(hoverCard.session.lastActivityAt)}
                </span>
              </div>
            </div>,
            document.body,
          )
        : null}

      {/* Floating project context menu */}
      {projectMenu ? (
        <div
          ref={projectMenuRef}
          style={{ top: projectMenu.top, left: projectMenu.left }}
          className="fixed z-50 w-40 overflow-hidden rounded-xl border border-line bg-canvas p-1 shadow-pop"
        >
          <button
            type="button"
            onClick={() => {
              const { cwd, envId } = projectMenu;
              setProjectMenu(null);
              void openProjectDir(cwd, envId);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink/85 transition-colors duration-150 hover:bg-hover hover:text-ink"
          >
            <FolderOpen className="h-3.5 w-3.5 text-muted" />
            打开目录
          </button>
          <button
            type="button"
            onClick={async () => {
              const cwd = projectMenu.cwd;
              setProjectMenu(null);
              const ok = await copyText(cwd);
              if (ok) addToast("info", `已复制路径：${cwd}`);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-ink/85 transition-colors duration-150 hover:bg-hover hover:text-ink"
          >
            <Copy className="h-3.5 w-3.5 text-muted" />
            复制目录路径
          </button>
        </div>
      ) : null}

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
          style={{ width: Math.min(sidebarWidth, 300) }}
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
      style={{ width: sidebarCollapsed ? 0 : sidebarWidth }}
      className={`relative flex h-full shrink-0 overflow-hidden ${
        sidebarResizing ? "" : "transition-[width] duration-200"
      }`}
    >
      {content}
      {!sidebarCollapsed ? (
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧边栏宽度"
          title="拖动调整宽度，双击恢复默认"
          onPointerDown={startResize}
          onDoubleClick={() => {
            setSidebarWidth(DEFAULT_SIDEBAR_WIDTH);
            commitSidebarWidth();
          }}
          className="group/resize absolute inset-y-0 right-0 z-20 flex w-2 cursor-col-resize items-center justify-center"
        >
          <span
            className={`h-full w-[2px] rounded-full transition-colors duration-150 ${
              sidebarResizing
                ? "bg-accent/70"
                : "bg-transparent group-hover/resize:bg-line-strong/80"
            }`}
          />
        </div>
      ) : null}
    </aside>
  );
}
