import { useEffect, useMemo, useRef, useState } from "react";
import { Database, Loader2, Minimize2 } from "lucide-react";
import type { ActiveSessionState } from "../types/protocol";
import { clamp, formatTokens, modelDisplayName } from "../lib/format";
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
  const view = useWorkbenchStore((s) => s.sessions[sessionId]);
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const sessionTotals = useMemo(() => {
    const msgs = view?.messages ?? [];
    let input = 0;
    let output = 0;
    let cacheRead = 0;
    let total = 0;
    for (const m of msgs) {
      const u = m.usage;
      if (!u) continue;
      input += u.input ?? 0;
      output += u.output ?? 0;
      cacheRead += u.cacheRead ?? 0;
      total +=
        u.totalTokens ??
        (u.input ?? 0) +
          (u.output ?? 0) +
          (u.cacheRead ?? 0) +
          (u.cacheWrite ?? 0);
    }
    const cacheDenom = input + cacheRead;
    const cacheHit = cacheDenom > 0 ? (cacheRead / cacheDenom) * 100 : null;
    return { total, input, output, cacheRead, cacheHit };
  }, [view?.messages]);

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
  const remaining =
    tokens !== null && contextWindow !== null
      ? Math.max(0, contextWindow - tokens)
      : null;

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
        : "查看会话用量与压缩";

  const barClass =
    pct !== null && pct >= 90
      ? "bg-danger"
      : pct !== null && pct >= 70
        ? "bg-warning"
        : "bg-ink/70";

  const pctTextClass =
    pct !== null && pct >= 90
      ? "text-danger"
      : pct !== null && pct >= 70
        ? "text-warning"
        : "text-ink";

  const totalMessages = Math.max(
    state.messageCount ?? 0,
    view?.totalMessages ?? 0,
    view?.messages.length ?? 0,
  );
  const turnCount = view?.turns?.length ?? 0;
  const modelLabel = state.model ? modelDisplayName(state.model) : "—";
  const isCompacting = !!state.isCompacting;
  const isStreaming = !!state.isStreaming;

  return (
    <div ref={containerRef} className="relative flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        title={detailLabel}
        aria-label="查看当前会话用量与压缩"
        className={`flex h-8 items-center gap-1.5 rounded-full px-2.5 text-[12px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink ${
          open ? "bg-hover text-ink" : ""
        }`}
      >
        <UsageRing pct={pct} />
        <span className="tabular-nums">{shortLabel}</span>
      </button>

      {open ? (
        <div className="absolute bottom-full right-0 z-40 mb-2 w-[292px] rounded-2xl border border-line bg-canvas p-3.5 text-[12px] shadow-pop">
          {/* Header */}
          <div className="flex items-center justify-between gap-2">
            <span className="flex items-center gap-1.5 text-[12.5px] font-medium text-ink">
              <Database className="h-3.5 w-3.5 text-ink/80" />
              会话用量
            </span>
            <span className={`font-medium tabular-nums ${pctTextClass}`}>
              {pct !== null ? `${pct.toFixed(1)}%` : "—"}
            </span>
          </div>

          {/* Progress bar */}
          <div className="mt-2.5 h-1.5 w-full overflow-hidden rounded-full bg-subtle">
            <div
              className={`h-full rounded-full transition-[width] duration-300 ${barClass}`}
              style={{ width: `${pct !== null ? Math.max(pct, 1.5) : 0}%` }}
            />
          </div>

          {/* Details */}
          <div className="mt-3 space-y-2 border-t border-line/70 pt-3">
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted">已用上下文</span>
              <span className="tabular-nums text-ink">
                {tokens !== null ? `${tokens.toLocaleString()} tok` : "—"}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted">上下文上限</span>
              <span className="tabular-nums text-muted">
                {contextWindow !== null
                  ? `${contextWindow.toLocaleString()} tok`
                  : "—"}
              </span>
            </div>
            {remaining !== null ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">剩余可用</span>
                <span className="tabular-nums text-muted">
                  {remaining.toLocaleString()} tok
                </span>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-3">
              <span className="shrink-0 text-muted">当前模型</span>
              <span
                className="truncate font-mono text-[11px] text-muted"
                title={
                  state.model
                    ? `${state.model.provider}/${state.model.id}`
                    : undefined
                }
              >
                {modelLabel}
              </span>
            </div>
            <div className="flex items-center justify-between gap-3">
              <span className="text-muted">对话规模</span>
              <span className="tabular-nums text-muted">
                {turnCount > 0 ? `${turnCount} 轮 · ` : ""}
                {totalMessages} 条消息
              </span>
            </div>
            {sessionTotals.total > 0 ? (
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">已加载累计</span>
                <span className="tabular-nums text-muted">
                  {formatTokens(sessionTotals.total)} tok
                  {sessionTotals.cacheHit !== null
                    ? ` · 缓存 ${sessionTotals.cacheHit.toFixed(0)}%`
                    : ""}
                </span>
              </div>
            ) : null}
          </div>

          {/* Footer compact action */}
          <div className="mt-3 border-t border-line/70 pt-2.5">
            <button
              type="button"
              disabled={isCompacting || isStreaming}
              onClick={() => {
                compact(sessionId);
                setOpen(false);
              }}
              title="总结历史对话以释放上下文空间"
              className="flex h-8 w-full items-center justify-between rounded-xl bg-subtle px-3 text-[12px] font-medium text-ink transition-colors duration-150 hover:bg-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="flex items-center gap-1.5">
                {isCompacting ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-muted" />
                ) : (
                  <Minimize2 className="h-3.5 w-3.5 text-muted" />
                )}
                <span>{isCompacting ? "正在压缩会话…" : "压缩会话"}</span>
              </span>
              <span className="font-mono text-[10.5px] font-normal text-faint">
                /compact
              </span>
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
