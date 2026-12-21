import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import {
  ArrowDown,
  Loader2,
  RefreshCw,
  RotateCcw,
  AlertTriangle,
} from "lucide-react";
import type { TurnSummary } from "../types/protocol";
import { formatMessageTime } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";
import { buildThreadView } from "../state/streamState";
import { groupThreadForRender } from "../state/renderItems";
import { ExecutionTrace } from "./ExecutionTrace";
import { MessageView } from "./MessageView";
import { OlderMessagesSkeleton } from "./Skeletons";

const TOP_LOAD_THRESHOLD_PX = 140;
const TURN_TIP_WIDTH = 296;
const TURN_TIP_EST_HEIGHT = 132;

interface TurnHoverState {
  turn: TurnSummary;
  top: number;
  left: number;
}

function cleanPreviewMarkdown(text: string): string {
  return text
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[`*_#>]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function ChatView({
  sessionId,
  bottomInset = 0,
}: {
  sessionId: string;
  bottomInset?: number;
}) {
  const view = useWorkbenchStore((s) => s.sessions[sessionId]);
  const recoverSession = useWorkbenchStore((s) => s.recoverSession);
  const loadOlderMessages = useWorkbenchStore((s) => s.loadOlderMessages);

  const scrollRef = useRef<HTMLDivElement>(null);
  const atBottomRef = useRef(true);
  const pendingAnchorRef = useRef<{
    prevScrollHeight: number;
    prevScrollTop: number;
  } | null>(null);
  const pendingJumpRef = useRef<{
    turnIndex: number;
    messageIndex: number;
  } | null>(null);

  const [atBottom, setAtBottom] = useState(true);
  const [activeTurn, setActiveTurn] = useState(0);
  const [hoveredTurn, setHoveredTurn] = useState<TurnHoverState | null>(null);

  const showTurnTip = (turn: TurnSummary, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const left = Math.min(
      rect.right + 10,
      window.innerWidth - TURN_TIP_WIDTH - 12,
    );
    const top = Math.max(
      12,
      Math.min(
        rect.top + rect.height / 2 - TURN_TIP_EST_HEIGHT / 2,
        window.innerHeight - TURN_TIP_EST_HEIGHT - 12,
      ),
    );
    setHoveredTurn({ turn, top, left });
  };

  const thread = useMemo(
    () => (view ? buildThreadView(view) : { messages: [], orphanTools: [] }),
    [view],
  );

  const renderBlocks = useMemo(
    () =>
      groupThreadForRender(
        thread.messages,
        thread.orphanTools,
        !!view?.state?.isStreaming,
      ),
    [thread.messages, thread.orphanTools, view?.state?.isStreaming],
  );

  // Full turn index from backend (covers both unloaded earlier turns and loaded turns).
  const turns = view?.turns ?? [];

  const turnIndexByMessageIndex = useMemo(() => {
    const map = new Map<number, number>();
    for (const t of turns) map.set(t.messageIndex, t.index);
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

  // Reset scroll state on session switch.
  useEffect(() => {
    atBottomRef.current = true;
    pendingAnchorRef.current = null;
    pendingJumpRef.current = null;
    setAtBottom(true);
    setHoveredTurn(null);
    setActiveTurn(Math.max(0, turns.length - 1));
    scrollToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  // Synchronously restore viewport anchor or finish a pending dot jump right after older messages prepend.
  const startIndex = view?.startIndex ?? 0;
  const loadingMore = view?.loadingMore ?? false;
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;

    if (pendingJumpRef.current !== null) {
      const targetIdx = pendingJumpRef.current.turnIndex;
      const target = el.querySelector<HTMLElement>(
        `[data-turn-index="${targetIdx}"]`,
      );
      if (target) {
        pendingJumpRef.current = null;
        pendingAnchorRef.current = null;
        atBottomRef.current = false;
        setAtBottom(false);
        target.scrollIntoView({ behavior: "smooth", block: "start" });
        setActiveTurn(targetIdx);
        return;
      }
    }

    const anchor = pendingAnchorRef.current;
    if (anchor) {
      pendingAnchorRef.current = null;
      const delta = el.scrollHeight - anchor.prevScrollHeight;
      if (delta > 0) {
        el.scrollTop = anchor.prevScrollTop + delta;
      }
    }
  }, [startIndex, thread.messages.length]);

  // Retry a queued dot jump if an earlier scroll-up page fetch just completed before reaching the target turn.
  useEffect(() => {
    if (loadingMore || pendingJumpRef.current === null || !view) return;
    const target = pendingJumpRef.current;
    if (target.messageIndex < view.startIndex) {
      void loadOlderMessages(sessionId, { fromIndex: target.messageIndex }).then(
        (ok) => {
          if (!ok && pendingJumpRef.current?.turnIndex === target.turnIndex) {
            pendingJumpRef.current = null;
          }
        },
      );
    } else {
      // Target range is loaded (e.g. non-DOM edge case): clear pending jump so auto-scroll is never stuck.
      pendingJumpRef.current = null;
    }
  }, [loadingMore, startIndex, sessionId, view, loadOlderMessages]);

  // Auto-scroll to bottom ONLY when tail grows (streaming / new messages), never on upward pagination.
  const tailKey = `${view?.totalMessages ?? 0}:${view?.streamingMessage ? 1 : 0}:${view?.streamingMessage?.content?.length ?? 0}:${thread.orphanTools.length}`;
  useEffect(() => {
    if (
      atBottomRef.current &&
      !pendingAnchorRef.current &&
      pendingJumpRef.current === null
    ) {
      scrollToBottom();
      setActiveTurn(Math.max(0, turns.length - 1));
    }
  }, [tailKey, turns.length, view?.state?.isStreaming, view?.retry, view?.processExit]);

  const triggerLoadOlder = () => {
    const el = scrollRef.current;
    if (!el || !view || !view.hasMore || view.loadingMore) return;
    const anchor = {
      prevScrollHeight: el.scrollHeight,
      prevScrollTop: el.scrollTop,
    };
    pendingAnchorRef.current = anchor;
    void loadOlderMessages(sessionId).then((ok) => {
      if (!ok && pendingAnchorRef.current === anchor) {
        pendingAnchorRef.current = null;
      }
    });
  };

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 90;
    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);

    if (
      el.scrollTop < TOP_LOAD_THRESHOLD_PX &&
      view?.hasMore &&
      !view.loadingMore
    ) {
      triggerLoadOlder();
    }

    if (turns.length > 1) {
      const nodes = el.querySelectorAll<HTMLElement>("[data-turn-index]");
      const containerTop = el.getBoundingClientRect().top;
      let current = activeTurn;
      let found = false;
      nodes.forEach((node) => {
        const idx = Number(node.dataset.turnIndex);
        if (Number.isNaN(idx)) return;
        const relTop = node.getBoundingClientRect().top - containerTop;
        if (relTop <= 120 || !found) {
          current = idx;
          found = true;
        }
      });
      if (found) setActiveTurn(current);
    }
  };

  const jumpToTurn = (turnIndex: number, messageIndex: number) => {
    const el = scrollRef.current;
    if (!el || !view) return;

    const target = el.querySelector<HTMLElement>(
      `[data-turn-index="${turnIndex}"]`,
    );
    if (target) {
      pendingJumpRef.current = null;
      atBottomRef.current = false;
      setAtBottom(false);
      target.scrollIntoView({ behavior: "smooth", block: "start" });
      setActiveTurn(turnIndex);
      return;
    }

    // Target turn is earlier than currently loaded range: load contiguously up to it, then jump.
    if (messageIndex < view.startIndex) {
      pendingJumpRef.current = { turnIndex, messageIndex };
      atBottomRef.current = false;
      setAtBottom(false);
      if (!view.loadingMore) {
        void loadOlderMessages(sessionId, { fromIndex: messageIndex }).then(
          (ok) => {
            if (!ok && pendingJumpRef.current?.turnIndex === turnIndex) {
              pendingJumpRef.current = null;
            }
          },
        );
      }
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
    !view.hasMore &&
    !isStreaming &&
    !isCompacting &&
    !view.retry &&
    !view.processExit;

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {/* Left-edge full turn minimap dots */}
      {turns.length >= 2 ? (
        <nav
          aria-label="对话定位"
          onMouseLeave={() => setHoveredTurn(null)}
          onScroll={() => setHoveredTurn(null)}
          className="no-scrollbar absolute left-2.5 top-1/2 z-10 hidden max-h-[65%] -translate-y-1/2 flex-col items-center gap-0 overflow-y-auto py-1 md:flex"
        >
          {turns.map((turn) => {
            const active = turn.index === activeTurn;
            const unloaded = turn.messageIndex < view.startIndex;
            return (
              <button
                key={`${turn.index}-${turn.messageIndex}`}
                type="button"
                onClick={() => {
                  setHoveredTurn(null);
                  jumpToTurn(turn.index, turn.messageIndex);
                }}
                onMouseEnter={(e) => showTurnTip(turn, e.currentTarget)}
                onFocus={(e) => showTurnTip(turn, e.currentTarget)}
                onBlur={() => setHoveredTurn(null)}
                aria-label={`跳转到第 ${turn.index + 1} 轮：${turn.preview}`}
                className="group flex h-3 w-3.5 shrink-0 items-center justify-center rounded-full transition-colors duration-150 hover:bg-hover"
              >
                <span
                  className={`block rounded-full transition-all ${
                    active
                      ? "h-1.5 w-1.5 bg-ink/80"
                      : unloaded
                        ? "h-1.5 w-1.5 bg-line-strong/55 group-hover:scale-125 group-hover:bg-ink/70"
                        : "h-1.5 w-1.5 bg-line-strong/90 group-hover:scale-125 group-hover:bg-ink/70"
                  }`}
                />
              </button>
            );
          })}
        </nav>
      ) : null}

      {hoveredTurn
        ? createPortal(
            <div
              role="tooltip"
              style={{
                top: hoveredTurn.top,
                left: hoveredTurn.left,
                width: TURN_TIP_WIDTH,
              }}
              className="pointer-events-none fixed z-50 rounded-2xl border border-line bg-canvas px-4 py-3 shadow-pop"
            >
              <div className="line-clamp-2 break-words text-[13.5px] font-medium leading-[19px] text-ink">
                {hoveredTurn.turn.preview}
              </div>
              {hoveredTurn.turn.replyPreview ? (
                <div className="mt-1.5 line-clamp-3 break-words text-[12px] leading-[18px] text-muted">
                  {cleanPreviewMarkdown(hoveredTurn.turn.replyPreview)}
                </div>
              ) : null}
              <div className="mt-2.5 flex items-center justify-between text-[11px] tabular-nums text-faint">
                <span>
                  {hoveredTurn.turn.index + 1} of {turns.length}
                </span>
                {hoveredTurn.turn.timestamp ? (
                  <span>{formatMessageTime(hoveredTurn.turn.timestamp)}</span>
                ) : null}
              </div>
            </div>,
            document.body,
          )
        : null}

      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div
          className="mx-auto w-full max-w-[860px] px-5 pt-6 md:px-9"
          style={{ paddingBottom: bottomInset + 24 }}
        >
          {/* Top pagination status / manual trigger */}
          {view.hasMore ? (
            <div className="mb-5">
              {view.loadingMore ? (
                <>
                  <OlderMessagesSkeleton />
                  <div className="flex justify-center">
                    <span className="flex items-center gap-1.5 rounded-full bg-subtle px-3 py-1 text-[11.5px] text-muted">
                      <Loader2 className="h-3 w-3 animate-spin" />
                      加载更早消息…
                    </span>
                  </div>
                </>
              ) : (
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={triggerLoadOlder}
                    className="rounded-full px-3 py-1 text-[11.5px] text-faint transition-colors duration-150 hover:bg-hover hover:text-ink"
                  >
                    向上滚动或点击加载更早消息
                  </button>
                </div>
              )}
            </div>
          ) : null}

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

          <div>
            {renderBlocks.map((block, index) => {
              const prev = index > 0 ? renderBlocks[index - 1] : null;
              const tightFollowUp =
                prev?.kind === "execution" &&
                block.kind === "message" &&
                block.item.message.role === "assistant";
              const spacing =
                index === 0 ? "" : tightFollowUp ? "mt-2.5" : "mt-6";

              if (block.kind === "execution") {
                return (
                  <div key={block.trace.key} className={spacing}>
                    <ExecutionTrace trace={block.trace} />
                  </div>
                );
              }

              return (
                <div key={block.item.key} className={spacing}>
                  <MessageView
                    item={block.item}
                    turnIndex={turnIndexByMessageIndex.get(
                      block.item.messageIndex,
                    )}
                    turnUsage={block.turnUsage}
                  />
                </div>
              );
            })}

            {view.retry ? (
              <div className="mt-6 flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 px-3.5 py-2.5 text-xs text-warning">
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
                className={`mt-6 flex items-start gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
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

            {view.processExit ? (() => {
              const isIdleRecycled = /idle timeout|recycled/i.test(
                view.processExit.error || "",
              );
              return (
                <div
                  className={`mt-6 flex items-start justify-between gap-3 rounded-xl border px-3.5 py-2.5 text-xs ${
                    isIdleRecycled
                      ? "border-line bg-subtle/70 text-muted"
                      : "border-danger/40 bg-danger/10 text-danger"
                  }`}
                >
                  <div className="min-w-0">
                    <div
                      className={`font-medium ${isIdleRecycled ? "text-ink/85" : ""}`}
                    >
                      {isIdleRecycled ? "会话已空闲休眠" : "Agent 进程异常退出"}
                    </div>
                    <div className="mt-0.5 break-words opacity-90">
                      {isIdleRecycled
                        ? "长时间未操作，已自动释放后台 Agent 进程以节省内存"
                        : view.processExit.error}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => void recoverSession(sessionId)}
                    className={`flex shrink-0 items-center gap-1.5 rounded-lg border bg-canvas px-2.5 py-1.5 text-xs font-medium transition ${
                      isIdleRecycled
                        ? "border-line text-ink hover:bg-hover"
                        : "border-danger/40 text-danger hover:border-danger/60 hover:bg-danger/15"
                    }`}
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    {isIdleRecycled ? "恢复会话" : "重新恢复"}
                  </button>
                </div>
              );
            })() : null}
          </div>
        </div>
      </div>

      {!atBottom ? (
        <button
          type="button"
          onClick={() => {
            pendingJumpRef.current = null;
            pendingAnchorRef.current = null;
            scrollToBottom("smooth");
            atBottomRef.current = true;
            setAtBottom(true);
          }}
          style={{ bottom: bottomInset + 12 }}
          className="absolute left-1/2 z-30 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-canvas px-3.5 py-1.5 text-[11.5px] text-muted shadow-pop transition-colors duration-150 hover:bg-hover hover:text-ink"
        >
          <ArrowDown className="h-3 w-3" />
          回到底部
        </button>
      ) : null}
    </div>
  );
}
