import { useEffect } from "react";
import { Plus, Waypoints } from "lucide-react";
import { CommandPalette } from "./components/CommandPalette";
import { SessionMetaBar } from "./components/SessionMetaBar";
import { SessionPane } from "./components/SessionPane";
import { Sidebar } from "./components/Sidebar";
import { TabBar } from "./components/TabBar";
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
    <main className="flex min-h-0 flex-1 flex-col items-center justify-center px-6 text-center">
      <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-line bg-panel text-accent shadow-soft">
        <Waypoints className="h-6 w-6" />
      </div>
      <h1 className="mt-4 text-lg font-semibold tracking-tight text-ink">
        pier · 栈桥
      </h1>
      <p className="mt-1.5 max-w-sm text-xs leading-6 text-muted">
        极简 Coding Agent 工作台。选择一个 WSL 工作区新建会话，或从左侧历史会话继续。
      </p>
      {initializing ? (
        <div className="mt-4 text-[11px] text-faint">正在连接 Daemon…</div>
      ) : null}
      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        <button
          type="button"
          onClick={() => setWorkspacePickerOpen(true)}
          className="flex items-center gap-1.5 rounded-lg bg-accent px-3.5 py-2 text-xs font-medium text-white shadow-soft transition hover:opacity-90"
        >
          <Plus className="h-3.5 w-3.5" />
          新建会话
        </button>
        <button
          type="button"
          onClick={() => setCommandPaletteOpen(true)}
          className="flex items-center gap-1.5 rounded-lg border border-line bg-panel px-3.5 py-2 text-xs text-muted transition hover:text-ink"
        >
          命令面板
          <kbd className="rounded border border-line bg-elevated px-1.5 py-0.5 text-[10px] text-faint">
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
    <div className="flex h-full w-full overflow-hidden bg-canvas text-ink">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TabBar />
        {activeTab ? <SessionMetaBar tab={activeTab} /> : null}
        {activeTab ? (
          <SessionPane key={activeTab.sessionId} tab={activeTab} />
        ) : (
          <EmptyState />
        )}
      </div>
      <WorkspacePicker />
      <CommandPalette />
      <ToastStack />
    </div>
  );
}
