import { useEffect, useRef, useState } from "react";
import { Gauge } from "lucide-react";
import type { ActiveSessionState } from "../types/protocol";
import { clamp, formatTokens } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";

export function ContextUsage({
  sessionId,
  state,
}: {
  sessionId: string;
  state: ActiveSessionState | null;
}) {
  const compact = useWorkbenchStore((s) => s.compact);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!confirmOpen) return;
    const onDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setConfirmOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [confirmOpen]);

  if (!state) return null;

  const usage = state.contextUsage;
  const tokens = usage?.tokens ?? null;
  const contextWindow =
    usage?.contextWindow ?? state.model?.contextWindow ?? null;
  let percent: number | null = null;
  if (typeof usage?.percent === "number") {
    percent = usage.percent;
  } else if (
    typeof tokens === "number" &&
    typeof contextWindow === "number" &&
    contextWindow > 0
  ) {
    percent = (tokens / contextWindow) * 100;
  }
  const pct = percent !== null ? clamp(percent, 0, 100) : null;

  const label =
    tokens !== null && contextWindow !== null
      ? `${formatTokens(tokens)} / ${formatTokens(contextWindow)}${
          pct !== null ? ` · ${Math.round(pct)}%` : ""
        }`
      : pct !== null
        ? `${Math.round(pct)}%`
        : "上下文 —";

  const barColor =
    pct !== null && pct >= 90
      ? "bg-danger"
      : pct !== null && pct >= 70
        ? "bg-warning"
        : "bg-accent";

  return (
    <div ref={containerRef} className="relative flex items-center">
      <button
        type="button"
        onClick={() => setConfirmOpen((v) => !v)}
        title="上下文用量，点击可手动压缩"
        className="flex h-7 items-center gap-1.5 rounded-md px-1.5 text-[11px] text-muted transition hover:bg-elevated hover:text-ink"
      >
        <Gauge className="h-3.5 w-3.5 shrink-0 text-faint" />
        <span className="hidden h-1.5 w-14 overflow-hidden rounded-full bg-line sm:block">
          <span
            className={`block h-full rounded-full transition-all ${barColor}`}
            style={{ width: `${pct !== null ? Math.min(100, pct) : 0}%` }}
          />
        </span>
        <span className="font-mono text-[10.5px]">{label}</span>
      </button>

      {confirmOpen ? (
        <div className="absolute bottom-full right-0 z-30 mb-2 w-56 rounded-lg border border-line bg-elevated p-3 shadow-pop">
          <div className="text-xs font-medium text-ink">压缩当前上下文？</div>
          <div className="mt-1 text-[11px] leading-5 text-muted">
            将触发手动 compact，可能较慢并消耗模型生成。
          </div>
          <div className="mt-2.5 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="rounded-md border border-line px-2 py-1 text-[11px] text-muted transition hover:bg-panel hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                compact(sessionId);
                setConfirmOpen(false);
              }}
              className="rounded-md bg-accent px-2.5 py-1 text-[11px] font-medium text-white transition hover:opacity-90"
            >
              压缩
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
