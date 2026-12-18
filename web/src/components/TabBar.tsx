import { useEffect, useState } from "react";
import {
  Command,
  PanelLeftOpen,
  Plus,
  X,
} from "lucide-react";
import { basename } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";

interface ContextMenuState {
  sessionId: string;
  x: number;
  y: number;
}

export function TabBar() {
  const tabs = useWorkbenchStore((s) => s.tabs);
  const activeTabId = useWorkbenchStore((s) => s.activeTabId);
  const sessions = useWorkbenchStore((s) => s.sessions);
  const setActiveTab = useWorkbenchStore((s) => s.setActiveTab);
  const closeTab = useWorkbenchStore((s) => s.closeTab);
  const toggleSidebar = useWorkbenchStore((s) => s.toggleSidebar);
  const sidebarCollapsed = useWorkbenchStore((s) => s.sidebarCollapsed);
  const setWorkspacePickerOpen = useWorkbenchStore(
    (s) => s.setWorkspacePickerOpen,
  );
  const setCommandPaletteOpen = useWorkbenchStore(
    (s) => s.setCommandPaletteOpen,
  );

  const [menu, setMenu] = useState<ContextMenuState | null>(null);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("blur", close);
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMenu(null);
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  return (
    <div className="relative flex h-11 shrink-0 items-center gap-1 border-b border-line bg-sidebar/60 px-2">
      <button
        type="button"
        onClick={toggleSidebar}
        title={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
        aria-label={sidebarCollapsed ? "展开侧边栏" : "折叠侧边栏"}
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition hover:bg-elevated hover:text-ink"
      >
        <PanelLeftOpen
          className={`h-3.5 w-3.5 transition-transform ${
            sidebarCollapsed ? "" : "rotate-180"
          }`}
        />
      </button>

      <div className="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto px-0.5">
        {tabs.map((tab) => {
          const view = sessions[tab.sessionId];
          const state = view?.state;
          const running =
            !!state?.isStreaming ||
            !!state?.isCompacting ||
            !!view?.retry;
          const crashed = !!view?.processExit;
          const active = tab.sessionId === activeTabId;
          return (
            <div
              key={tab.sessionId}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              onClick={() => setActiveTab(tab.sessionId)}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  setActiveTab(tab.sessionId);
                }
              }}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenu({
                  sessionId: tab.sessionId,
                  x: Math.min(e.clientX, window.innerWidth - 200),
                  y: e.clientY,
                });
              }}
              className={`group flex h-8 max-w-[230px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs transition ${
                active
                  ? "border-line bg-panel text-ink shadow-soft"
                  : "border-transparent text-muted hover:bg-panel/60 hover:text-ink"
              }`}
              title={`${tab.title} — ${tab.cwd}`}
            >
              <span
                className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                  crashed
                    ? "bg-danger"
                    : running
                      ? "animate-breathe bg-warning"
                      : "bg-success"
                }`}
              />
              <span className="min-w-0 max-w-[120px] truncate font-medium">
                {tab.title || "会话"}
              </span>
              <span className="hidden max-w-[54px] truncate text-[10px] text-faint sm:inline">
                {basename(tab.cwd)}
              </span>
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(tab.sessionId);
                }}
                className="flex h-4 w-4 shrink-0 items-center justify-center rounded text-faint opacity-70 transition hover:bg-line/70 hover:text-ink group-hover:opacity-100"
                title="关闭标签页（保留进程）"
                aria-label="关闭标签页"
              >
                <X className="h-3 w-3" />
              </button>
            </div>
          );
        })}
      </div>

      <button
        type="button"
        onClick={() => setWorkspacePickerOpen(true)}
        title="新建会话"
        aria-label="新建会话"
        className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-muted transition hover:bg-elevated hover:text-ink"
      >
        <Plus className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={() => setCommandPaletteOpen(true)}
        title="命令面板 (Ctrl+K)"
        className="flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-line bg-panel px-2 text-[11px] text-muted transition hover:text-ink"
      >
        <Command className="h-3 w-3" />
        <kbd className="font-sans text-[10px]">Ctrl K</kbd>
      </button>

      {menu ? (
        <div
          className="fixed z-50 w-48 overflow-hidden rounded-lg border border-line bg-elevated p-1 shadow-pop"
          style={{ left: menu.x, top: menu.y }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => {
              const id = menu.sessionId;
              setMenu(null);
              void closeTab(id);
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-ink transition hover:bg-panel"
          >
            关闭标签页（保留进程）
          </button>
          <button
            type="button"
            onClick={() => {
              const id = menu.sessionId;
              setMenu(null);
              void closeTab(id, { terminate: true });
            }}
            className="flex w-full items-center rounded-md px-2.5 py-1.5 text-left text-xs text-danger transition hover:bg-danger/10"
          >
            关闭并释放进程
          </button>
        </div>
      ) : null}
    </div>
  );
}
