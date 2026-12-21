import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import {
  Folder,
  Minus,
  Monitor,
  Moon,
  MoreVertical,
  PanelLeft,
  Power,
  Square,
  Sun,
  X,
} from "lucide-react";
import { basename, truncateMiddle } from "../lib/format";
import {
  closeWindow,
  hasNativeWindowControls,
  isWindowMaximized,
  minimizeWindow,
  toggleMaximizeWindow,
} from "../lib/windowBridge";
import {
  useThemeStore,
  type ThemeMode,
} from "../state/themeStore";
import { useWorkbenchStore } from "../state/workbenchStore";
import { RunningBars } from "./RunningBars";

function PierMark() {
  return (
    <svg
      viewBox="0 0 20 20"
      fill="none"
      aria-hidden="true"
      className="h-5 w-5 text-ink"
    >
      <path
        d="M3 14.5h14M5.5 14.5V8.5M14.5 14.5V8.5M3.5 8.5c2.2-3 4.3-4 6.5-4s4.3 1 6.5 4"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="8.8" r="1.35" fill="currentColor" />
    </svg>
  );
}

function RestoreIcon() {
  return (
    <svg
      viewBox="0 0 12 12"
      fill="none"
      aria-hidden="true"
      className="h-3 w-3"
    >
      <rect
        x="2"
        y="3.5"
        width="6.5"
        height="6.5"
        rx="1"
        stroke="currentColor"
        strokeWidth="1.15"
      />
      <path
        d="M4.2 3.5V2.6c0-.33.27-.6.6-.6h4.6c.33 0 .6.27.6.6v4.6c0 .33-.27.6-.6.6h-.9"
        stroke="currentColor"
        strokeWidth="1.15"
      />
    </svg>
  );
}

const THEME_OPTIONS: Array<{ mode: ThemeMode; label: string }> = [
  { mode: "system", label: "跟随系统" },
  { mode: "light", label: "浅色" },
  { mode: "dark", label: "暗色" },
];

export function TitleBar() {
  const bootstrap = useWorkbenchStore((s) => s.bootstrap);
  const tabs = useWorkbenchStore((s) => s.tabs);
  const activeTabId = useWorkbenchStore((s) => s.activeTabId);
  const sessions = useWorkbenchStore((s) => s.sessions);
  const sidebarCollapsed = useWorkbenchStore((s) => s.sidebarCollapsed);
  const sidebarWidth = useWorkbenchStore((s) => s.sidebarWidth);
  const sidebarResizing = useWorkbenchStore((s) => s.sidebarResizing);
  const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
  const terminateSession = useWorkbenchStore((s) => s.terminateSession);

  const themeMode = useThemeStore((s) => s.mode);
  const setThemeMode = useThemeStore((s) => s.setMode);

  const activeTab = tabs.find((tab) => tab.sessionId === activeTabId) ?? null;
  const view = activeTab ? sessions[activeTab.sessionId] : undefined;
  const state = view?.state ?? null;

  const [menuOpen, setMenuOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const nativeControls = hasNativeWindowControls();

  useEffect(() => {
    if (!nativeControls) return;
    let active = true;
    const sync = () => {
      void isWindowMaximized().then((val) => {
        if (active) setMaximized(val);
      });
    };
    sync();
    window.addEventListener("resize", sync);
    return () => {
      active = false;
      window.removeEventListener("resize", sync);
    };
  }, [nativeControls]);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setMenuOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  const cwd = state?.cwd || activeTab?.cwd || "";
  const projectName = cwd ? basename(cwd) : "";
  const sessionTitle = state?.title || activeTab?.title || "";
  const envLabel = state?.envLabel || activeTab?.envLabel;
  const provider = state?.provider || activeTab?.provider || "pi";
  const pending = state?.pendingMessageCount ?? 0;

  const headerEnvText = useMemo(() => {
    const normalize = (raw: string) =>
      raw.replace(/\s*本机$/, "").replace(" · ", ": ");
    if (envLabel) {
      return normalize(envLabel);
    }
    const envs = bootstrap?.environments ?? [];
    const defaultEnv =
      envs.find((e) => e.id === bootstrap?.defaultEnvId) ?? envs[0];
    if (defaultEnv?.label) {
      return normalize(defaultEnv.label);
    }
    if (bootstrap?.distro) {
      return `WSL: ${bootstrap.distro}`;
    }
    return "Local";
  }, [envLabel, bootstrap]);

  const retrying = !!view?.retry;
  const compacting = !!state?.isCompacting;
  const streaming = !!state?.isStreaming;
  const exitInfo = view?.processExit ?? null;
  const idleRecycled = !!exitInfo && /idle timeout|recycled/i.test(exitInfo.error || "");

  let statusPill: {
    label: string;
    dot?: string;
    bars?: boolean;
    tone: string;
  } | null = null;
  if (idleRecycled) {
    statusPill = {
      label: "已休眠",
      dot: "bg-faint",
      tone: "text-muted bg-elevated",
    };
  } else if (exitInfo) {
    statusPill = {
      label: "已退出",
      dot: "bg-danger",
      tone: "text-danger bg-danger/10",
    };
  } else if (retrying) {
    statusPill = {
      label: "重试中",
      dot: "bg-warning animate-breathe",
      tone: "text-warning bg-warning/10",
    };
  } else if (compacting) {
    statusPill = {
      label: "压缩中",
      dot: "bg-accent animate-breathe",
      tone: "text-accent bg-accent-soft",
    };
  } else if (streaming) {
    statusPill = {
      label: "运行中",
      bars: true,
      tone: "text-muted bg-elevated",
    };
  }

  return (
    <header className="app-drag flex h-[42px] shrink-0 select-none items-center bg-shell text-ink">
      {/* Left cluster aligned with sidebar width */}
      <div
        style={{ "--sidebar-w": `${sidebarWidth}px` } as CSSProperties}
        className={`flex shrink-0 items-center gap-1.5 pl-2.5 pr-2 ${
          sidebarResizing ? "" : "transition-[width] duration-200"
        } ${sidebarCollapsed ? "w-auto" : "md:w-[var(--sidebar-w)]"}`}
      >
        <button
          type="button"
          onClick={toggleSidebar}
          title={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
          aria-label={sidebarCollapsed ? "展开侧边栏" : "收起侧边栏"}
          className="app-no-drag group relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-ink transition-colors duration-150 hover:bg-hover focus-visible:bg-hover focus-visible:outline-none"
        >
          <span className="flex items-center justify-center transition-all duration-150 group-hover:scale-90 group-hover:opacity-0 group-focus-visible:scale-90 group-focus-visible:opacity-0">
            <PierMark />
          </span>
          <span className="pointer-events-none absolute inset-0 flex items-center justify-center scale-90 text-muted opacity-0 transition-all duration-150 group-hover:scale-100 group-hover:text-ink group-hover:opacity-100 group-focus-visible:scale-100 group-focus-visible:text-ink group-focus-visible:opacity-100">
            <PanelLeft className="h-4 w-4" />
          </span>
        </button>

        <div
          className="app-no-drag flex min-w-0 items-center rounded-full bg-hover/70 px-2 py-0.5 text-[11px] text-muted"
          title={headerEnvText}
        >
          <span className="truncate">{headerEnvText}</span>
        </div>
      </div>

      {/* Center breadcrumb aligned over the main card */}
      <div className="flex min-w-0 flex-1 items-center px-2">
        {activeTab ? (
          <div
            className="flex min-w-0 items-center text-[13px]"
            title={[envLabel, cwd].filter(Boolean).join(" · ")}
          >
            {projectName ? (
              <>
                <span className="shrink-0 text-muted">{projectName}</span>
                <span className="mx-1.5 shrink-0 text-faint">/</span>
              </>
            ) : null}
            <span className="truncate font-medium text-ink">
              {sessionTitle || "未命名会话"}
            </span>
          </div>
        ) : (
          <span className="text-[13px] font-medium text-muted">pier</span>
        )}
      </div>

      {/* Right controls */}
      <div className="app-no-drag flex h-full shrink-0 items-center">
        <div className="flex items-center gap-1.5 pr-2">
          {pending > 0 ? (
            <span className="rounded-full bg-warning/15 px-2 py-0.5 text-[10.5px] font-medium text-warning">
              队列 {pending}
            </span>
          ) : null}

          {statusPill ? (
            <span
              className={`flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px] font-medium ${statusPill.tone}`}
            >
              {statusPill.bars ? (
                <RunningBars className="h-2.5" />
              ) : statusPill.dot ? (
                <span className={`h-1.5 w-1.5 rounded-full ${statusPill.dot}`} />
              ) : null}
              {statusPill.label}
            </span>
          ) : null}

          {/* More menu */}
          <div ref={menuRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              title="会话与视图选项"
              aria-label="会话与视图选项"
              className={`flex h-8 w-8 items-center justify-center rounded-full text-muted transition-colors duration-150 hover:bg-hover hover:text-ink ${
                menuOpen ? "bg-hover text-ink" : ""
              }`}
            >
              <MoreVertical className="h-[15px] w-[15px]" />
            </button>

            {menuOpen ? (
              <div className="absolute right-0 top-full z-50 mt-1 w-64 overflow-hidden rounded-xl border border-line bg-canvas p-1.5 shadow-pop">
                {activeTab ? (
                  <>
                    <div className="rounded-lg bg-subtle px-2.5 py-2">
                      <div className="flex items-center gap-1.5 text-[11px] font-medium text-ink">
                        <Folder className="h-3.5 w-3.5 shrink-0 text-muted" />
                        <span className="truncate">{projectName || cwd}</span>
                      </div>
                      <div
                        className="mt-1 truncate font-mono text-[10.5px] text-muted"
                        title={cwd}
                      >
                        {truncateMiddle(cwd, 44)}
                      </div>
                      <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-faint">
                        <span className="rounded bg-canvas px-1.5 py-0.5 font-mono uppercase text-muted">
                          {provider}
                        </span>
                        {envLabel ? (
                          <span className="truncate rounded bg-canvas px-1.5 py-0.5 text-muted">
                            {envLabel}
                          </span>
                        ) : null}
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        const ok =
                          typeof window === "undefined" ||
                          typeof window.confirm !== "function" ||
                          window.confirm(
                            "关闭并释放该会话的 Agent 进程？历史记录仍会保留在磁盘。",
                          );
                        if (ok) void terminateSession(activeTab.sessionId);
                      }}
                      className="mt-1 flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-muted transition hover:bg-danger/10 hover:text-danger"
                    >
                      <Power className="h-3.5 w-3.5" />
                      释放当前会话进程
                    </button>

                    <div className="my-1.5 h-px bg-line" />
                  </>
                ) : null}

                <div className="px-2 py-1 text-[10.5px] font-medium text-faint">
                  外观主题
                </div>
                <div className="mx-1 mb-1 flex items-center gap-0.5 rounded-lg bg-subtle p-0.5">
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
              </div>
            ) : null}
          </div>
        </div>

        {/* Native Win11 window buttons inside MyGo desktop shell */}
        {nativeControls ? (
          <div className="flex h-full items-center">
            <button
              type="button"
              onClick={minimizeWindow}
              title="最小化"
              aria-label="最小化"
              className="flex h-full w-11 items-center justify-center text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
            >
              <Minus className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                void toggleMaximizeWindow().then((val) => {
                  if (typeof val === "boolean") setMaximized(val);
                });
              }}
              title={maximized ? "还原" : "最大化"}
              aria-label={maximized ? "还原" : "最大化"}
              className="flex h-full w-11 items-center justify-center text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
            >
              {maximized ? (
                <RestoreIcon />
              ) : (
                <Square className="h-3 w-3" />
              )}
            </button>
            <button
              type="button"
              onClick={closeWindow}
              title="关闭"
              aria-label="关闭"
              className="flex h-full w-11 items-center justify-center text-muted transition hover:bg-[#e81123] hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        ) : null}
      </div>
    </header>
  );
}
