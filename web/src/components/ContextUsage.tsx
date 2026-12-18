import { useEffect, useRef, useState } from "react";
import type { ActiveSessionState } from "../types/protocol";
import { clamp, formatTokens } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";

function UsageRing({ pct }: { pct: number | null }) {
  const radius = 5.2;
  const circumference = 2 * Math.PI * radius;
  const ratio = pct !== null ? clamp(pct, 0, 100) / 100 : 0;
  const dashOffset = circumference * (1 - ratio);
  const strokeClass =
    pct !== null && pct >= 90
      ? "text-danger"
      : pct !== null && pct >= 70
        ? "text-warning"
        : "text-muted";

  return (
    <svg
      viewBox="0 0 14 14"
      aria-hidden="true"
      className="h-3.5 w-3.5 shrink-0 -rotate-90"
    >
      <circle
        cx="7"
        cy="7"
        r={radius}
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        className="text-line-strong/60"
      />
      {pct !== null ? (
        <circle
          cx="7"
          cy="7"
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={dashOffset}
          className={strokeClass}
        />
      ) : null}
    </svg>
  );
}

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
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setConfirmOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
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

  const shortLabel =
    pct !== null
      ? `${Math.round(pct)}%`
      : tokens !== null
        ? formatTokens(tokens)
        : "上下文";

  const detailLabel =
    tokens !== null && contextWindow !== null
      ? `${formatTokens(tokens)} / ${formatTokens(contextWindow)}${
          pct !== null ? ` (${Math.round(pct)}%)` : ""
        }`
      : pct !== null
        ? `已使用 ${Math.round(pct)}%`
        : "暂无上下文用量";

  return (
    <div ref={containerRef} className="relative flex items-center">
      <button
        type="button"
        onClick={() => setConfirmOpen((v) => !v)}
        title={`${detailLabel} · 点击可手动压缩`}
        aria-label="上下文用量与压缩"
        className={`flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink ${
          confirmOpen ? "bg-hover text-ink" : ""
        }`}
      >
        <UsageRing pct={pct} />
        <span className="tabular-nums">{shortLabel}</span>
      </button>

      {confirmOpen ? (
        <div className="absolute bottom-full right-0 z-40 mb-2 w-60 rounded-xl border border-line bg-canvas p-3 shadow-pop">
          <div className="text-xs font-medium text-ink">上下文用量</div>
          <div className="mt-1 font-mono text-[11px] text-muted">
            {detailLabel}
          </div>
          <div className="mt-1.5 text-[11px] leading-5 text-faint">
            手动执行 compact 将总结历史对话以释放上下文空间。
          </div>
          <div className="mt-3 flex justify-end gap-1.5">
            <button
              type="button"
              onClick={() => setConfirmOpen(false)}
              className="rounded-full border border-line px-3 py-1 text-[11px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
            >
              取消
            </button>
            <button
              type="button"
              onClick={() => {
                compact(sessionId);
                setConfirmOpen(false);
              }}
              className="rounded-lg bg-ink px-2.5 py-1 text-[11px] font-medium text-canvas transition hover:opacity-90"
            >
              压缩上下文
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
