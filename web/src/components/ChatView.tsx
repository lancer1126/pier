import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Loader2,
  RefreshCw,
  RotateCcw,
  AlertTriangle,
} from "lucide-react";
import { useWorkbenchStore } from "../state/workbenchStore";
import { buildThreadView } from "../state/streamState";
import { MessageView } from "./MessageView";
import { ToolCard } from "./ToolCard";

export function ChatView({ sessionId }: { sessionId: string }) {
  const view = useWorkbenchStore((s) => s.sessions[sessionId]);
  const recoverSession = useWorkbenchStore((s) => s.recoverSession);

  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  const [activeTurn, setActiveTurn] = useState(0);

  const thread = useMemo(
    () => (view ? buildThreadView(view) : { messages: [], orphanTools: [] }),
    [view],
  );

  // Extract user turns for the left-edge minimap dots.
  const turns = useMemo(() => {
    const list: Array<{ index: number; key: string; preview: string }> = [];
    for (const item of thread.messages) {
      if (item.message.role !== "user") continue;
      const text = (item.message.content ?? [])
        .filter((p): p is { type: "text"; text: string } => p.type === "text")
        .map((p) => p.text)
        .join(" ")
        .trim();
      list.push({
        index: list.length,
        key: item.key,
        preview: text.slice(0, 60) || `第 ${list.length + 1} 轮`,
      });
    }
    return list;
  }, [thread.messages]);

  const turnIndexByKey = useMemo(() => {
    const map = new Map<string, number>();
    for (const t of turns) map.set(t.key, t.index);
    return map;
  }, [turns]);

  const scrollToBottom = (behavior: ScrollBehavior = "auto") => {
    const el = scrollRef.current;
    if (!el) return;
    try {
      el.scrollTo({ top: el.scrollHeight, behavior });
    } catch {
      el.scrollTop = el.scrollHeight;
    }
  };

  useEffect(() => {
    atBottomRef.current = true;
    setAtBottom(true);
    setActiveTurn(Math.max(0, turns.length - 1));
    scrollToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (atBottomRef.current) {
      scrollToBottom();
      setActiveTurn(Math.max(0, turns.length - 1));
    }
  }, [thread, turns.length, view?.state?.isStreaming, view?.retry, view?.processExit]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 90;
    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);

    if (turns.length > 1) {
      const nodes = el.querySelectorAll<HTMLElement>("[data-turn-index]");
      const containerTop = el.getBoundingClientRect().top;
      let current = 0;
      nodes.forEach((node) => {
        const idx = Number(node.dataset.turnIndex);
        if (Number.isNaN(idx)) return;
        const relTop = node.getBoundingClientRect().top - containerTop;
        if (relTop <= 120) {
          current = idx;
        }
      });
      setActiveTurn(current);
    }
  };

  const jumpToTurn = (index: number) => {
    const el = scrollRef.current;
    if (!el) return;
    const target = el.querySelector<HTMLElement>(
      `[data-turn-index="${index}"]`,
    );
    if (target) {
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      setActiveTurn(index);
    }
  };

  if (!view) return null;

  const state = view.state;
  const isStreaming = state?.isStreaming ?? false;
  const isCompacting = state?.isCompacting ?? false;
  const compactionError = view.compactionInfo?.errorMessage;
  const isEmpty =
    thread.messages.length === 0 &&
    thread.orphanTools.length === 0 &&
    !isStreaming &&
    !isCompacting &&
    !view.retry &&
    !view.processExit;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Left-edge turn minimap dots */}
      {turns.length >= 2 ? (
        <nav
          aria-label="对话定位"
          className="absolute left-3 top-1/2 z-10 hidden -translate-y-1/2 flex-col items-center gap-1.5 md:flex"
        >
          {turns.slice(-24).map((turn) => {
            const active = turn.index === activeTurn;
            return (
              <button
                key={turn.key}
                type="button"
                onClick={() => jumpToTurn(turn.index)}
                title={turn.preview}
                aria-label={`跳转到第 ${turn.index + 1} 轮：${turn.preview}`}
                className="group flex h-4 w-4 items-center justify-center rounded-full transition-colors duration-150 hover:bg-hover"
              >
                <span
                  className={`block rounded-full transition-all ${
                    active
                      ? "h-1.5 w-1.5 bg-ink/75"
                      : "h-1.5 w-1.5 bg-line-strong/80 group-hover:scale-125 group-hover:bg-ink/70"
                  }`}
                />
              </button>
            );
          })}
        </nav>
      ) : null}

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-[740px] px-5 py-6 md:px-9">
          {isEmpty ? (
            <div className="flex min-h-[42vh] flex-col items-center justify-center text-center">
              <div className="text-[15px] font-medium text-ink/85">
                有什么可以帮你？
              </div>
              <div className="mt-1.5 text-xs text-faint">
                输入问题开始对话，@ 引用工作区文件，/ 调用斜杠命令
              </div>
            </div>
          ) : null}

          <div className="space-y-6">
            {thread.messages.map((item) => (
              <MessageView
                key={item.key}
                item={item}
                turnIndex={turnIndexByKey.get(item.key)}
              />
            ))}

            {thread.orphanTools.length > 0 ? (
              <div className="space-y-1">
                {thread.orphanTools.map((tool) => (
                  <ToolCard key={tool.toolCallId} tool={tool} />
                ))}
              </div>
            ) : null}

            {view.retry ? (
              <div className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-warning">
                <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />
                <div className="min-w-0">
                  <div className="font-medium">
                    自动重试中（第 {view.retry.attempt}
                    {view.retry.maxAttempts
                      ? ` / ${view.retry.maxAttempts}`
                      : ""}{" "}
                    次）
                    {view.retry.delayMs
                      ? ` · 等待 ${Math.round(view.retry.delayMs / 1000)}s`
                      : ""}
                  </div>
                  {view.retry.errorMessage ? (
                    <div className="mt-0.5 break-words opacity-90">
                      {view.retry.errorMessage}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {isCompacting || compactionError ? (
              <div
                className={`flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                  compactionError
                    ? "border-danger/40 bg-danger/10 text-danger"
                    : "border-accent/35 bg-accent-soft/60 text-accent"
                }`}
              >
                {compactionError ? (
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                ) : (
                  <Loader2 className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin" />
                )}
                <div className="min-w-0">
                  <div className="font-medium">
                    {isCompacting
                      ? "正在压缩上下文…"
                      : view.compactionInfo?.aborted
                        ? "上下文压缩已中断"
                        : "上下文压缩失败"}
                  </div>
                  {compactionError ? (
                    <div className="mt-0.5 break-words">
                      {compactionError}
                    </div>
                  ) : view.compactionInfo?.reason ? (
                    <div className="mt-0.5 opacity-90">
                      {view.compactionInfo.reason}
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {view.processExit ? (
              <div className="flex items-start justify-between gap-3 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2.5 text-xs text-danger">
                <div className="min-w-0">
                  <div className="font-medium">Agent 进程异常退出</div>
                  <div className="mt-0.5 break-words opacity-90">
                    {view.processExit.error}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void recoverSession(sessionId)}
                  className="flex shrink-0 items-center gap-1.5 rounded-lg border border-danger/40 bg-canvas px-2.5 py-1.5 text-xs font-medium text-danger transition hover:border-danger/60 hover:bg-danger/15"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  重新恢复
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {!atBottom ? (
        <button
          type="button"
          onClick={() => {
            scrollToBottom("smooth");
            atBottomRef.current = true;
            setAtBottom(true);
          }}
          className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-canvas px-3.5 py-1.5 text-[11.5px] text-muted shadow-pop transition-colors duration-150 hover:bg-hover hover:text-ink"
        >
          <ArrowDown className="h-3 w-3" />
          回到底部
        </button>
      ) : null}
    </div>
  );
}
