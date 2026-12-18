import { Folder, Power } from "lucide-react";
import { truncateMiddle } from "../lib/format";
import type { TabInfo } from "../state/workbenchStore";
import { useWorkbenchStore } from "../state/workbenchStore";

export function SessionMetaBar({ tab }: { tab: TabInfo }) {
  const view = useWorkbenchStore((s) => s.sessions[tab.sessionId]);
  const terminateSession = useWorkbenchStore((s) => s.terminateSession);
  const state = view?.state ?? null;

  const retrying = !!view?.retry;
  const compacting = !!state?.isCompacting;
  const streaming = !!state?.isStreaming;
  const crashed = !!view?.processExit;

  let statusLabel = "空闲";
  let statusDot = "bg-success";
  if (crashed) {
    statusLabel = "已退出";
    statusDot = "bg-danger";
  } else if (retrying) {
    statusLabel = "自动重试中";
    statusDot = "bg-warning animate-breathe";
  } else if (compacting) {
    statusLabel = "压缩中";
    statusDot = "bg-accent animate-breathe";
  } else if (streaming) {
    statusLabel = "执行中";
    statusDot = "bg-warning animate-breathe";
  }

  const provider = state?.provider || tab.provider || "pi";
  const envLabel = state?.envLabel || tab.envLabel;
  const cwd = state?.cwd || tab.cwd;
  const pending = state?.pendingMessageCount ?? 0;

  return (
    <div className="flex h-8 shrink-0 items-center gap-2.5 border-b border-line bg-panel/50 px-4 text-[11px] text-muted">
      <span className="rounded border border-line bg-elevated px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wide text-ink">
        {provider}
      </span>
      {envLabel ? (
        <span className="shrink-0 rounded border border-accent/25 bg-accent-soft px-1.5 py-0.5 text-[10px] text-accent">
          {envLabel}
        </span>
      ) : null}
      <span
        className="flex min-w-0 flex-1 items-center gap-1.5"
        title={cwd}
      >
        <Folder className="h-3 w-3 shrink-0 text-faint" />
        <span className="truncate font-mono text-[10.5px] text-muted">
          {truncateMiddle(cwd, 120)}
        </span>
      </span>
      {pending > 0 ? (
        <span className="shrink-0 rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-[10px] text-warning">
          待处理 {pending}
        </span>
      ) : null}
      <span className="flex shrink-0 items-center gap-1.5">
        <span className={`h-1.5 w-1.5 rounded-full ${statusDot}`} />
        {statusLabel}
      </span>
      <button
        type="button"
        onClick={() => {
          const ok =
            typeof window === "undefined" ||
            typeof window.confirm !== "function" ||
            window.confirm(
              "关闭并释放该会话的 Agent 进程？历史记录仍会保留在磁盘。",
            );
          if (ok) void terminateSession(tab.sessionId);
        }}
        title="释放会话进程（保留历史记录）"
        className="flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] text-faint transition hover:bg-danger/10 hover:text-danger"
      >
        <Power className="h-3 w-3" />
        释放进程
      </button>
    </div>
  );
}
