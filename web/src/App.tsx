import { useEffect } from "react";
import { Plus, Search } from "lucide-react";
import { CommandPalette } from "./components/CommandPalette";
import { GlobalTooltip } from "./components/GlobalTooltip";
import { SessionPane } from "./components/SessionPane";
import { Sidebar } from "./components/Sidebar";
import { ChatSkeleton } from "./components/Skeletons";
import { TitleBar } from "./components/TitleBar";
import { ToastStack } from "./components/ToastStack";
import { WorkspacePicker } from "./components/WorkspacePicker";
import { useWorkbenchStore } from "./state/workbenchStore";

function EmptyState() {
  const setWorkspacePickerOpen = useWorkbenchStore(
    (s) => s.setWorkspacePickerOpen,
  );
  const setCommandPaletteOpen = useWorkbenchStore(
    (s) => s.setCommandPaletteOpen,
  );
  const initializing = useWorkbenchStore((s) => s.initializing);

  return (
    <main className="relative flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="flex h-11 w-11 items-center justify-center rounded-2xl border border-line bg-subtle text-ink">
        <svg
          viewBox="0 0 20 20"
          fill="none"
          aria-hidden="true"
          className="h-5 w-5"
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
      </div>
      <h1 className="mt-4 text-[17px] font-semibold tracking-tight text-ink">
        pier
      </h1>
      <p className="mt-1.5 max-w-sm text-[13px] leading-6 text-muted">
        选择一个项目目录开始新对话，或从左侧历史会话继续。
      </p>
      {initializing ? (
        <div className="mt-3 text-[11px] text-faint">正在连接服务…</div>
      ) : null}
      <div className="mt-6 flex flex-wrap items-center justify-center gap-2.5">
        <button
          type="button"
          onClick={() => setWorkspacePickerOpen(true)}
          className="flex items-center gap-1.5 rounded-full bg-ink px-4 py-2 text-xs font-medium text-canvas transition hover:opacity-85"
        >
          <Plus className="h-3.5 w-3.5" />
          新建
        </button>
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex items-center gap-1.5 rounded-full border border-line bg-subtle/60 px-4 py-2 text-xs text-muted transition hover:border-line-strong hover:bg-active/70 hover:text-ink"
        >
          <Search className="h-3.5 w-3.5" />
          搜索
          <kbd className="ml-0.5 rounded bg-canvas px-1.5 py-0.5 font-mono text-[10px] text-faint">
            Ctrl K
          </kbd>
        </button>
      </div>
    </main>
  );
}

export default function App() {
  const tabs = useWorkbenchStore((s) => s.tabs);
  const activeTabId = useWorkbenchStore((s) => s.activeTabId);
  const openingSession = useWorkbenchStore((s) => s.openingSession);
  const sidebarCollapsed = useWorkbenchStore((s) => s.sidebarCollapsed);
  const activeTab = tabs.find((tab) => tab.sessionId === activeTabId) ?? null;

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        const store = useWorkbenchStore.getState();
        store.setCommandPaletteOpen(!store.commandPaletteOpen);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-shell text-ink">
      <TitleBar />
      <div className="flex min-h-0 flex-1 overflow-hidden">
        <Sidebar />
        <div
          className={`flex min-w-0 flex-1 flex-col pb-2 pr-2 ${
            sidebarCollapsed ? "pl-2" : "pl-2 md:pl-0"
          }`}
        >
          <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[14px] bg-canvas shadow-card">
            {openingSession ? (
              <ChatSkeleton title={openingSession.title} />
            ) : activeTab ? (
              <SessionPane key={activeTab.sessionId} tab={activeTab} />
            ) : (
              <EmptyState />
            )}
          </div>
        </div>
      </div>
      <WorkspacePicker />
      <CommandPalette />
      <ToastStack />
      <GlobalTooltip />
    </div>
  );
}
