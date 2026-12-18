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

  const thread = useMemo(
    () => (view ? buildThreadView(view) : { messages: [], orphanTools: [] }),
    [view],
  );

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
    scrollToBottom();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => {
    if (atBottomRef.current) scrollToBottom();
  }, [thread, view?.state?.isStreaming, view?.retry, view?.processExit]);

  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distance < 90;
    atBottomRef.current = nearBottom;
    setAtBottom(nearBottom);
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
      <div
        ref={scrollRef}
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto w-full max-w-[820px] px-4 py-6 sm:px-6">
          {isEmpty ? (
            <div className="flex min-h-[40vh] flex-col items-center justify-center text-center">
              <div className="text-sm font-medium text-muted">
                开始与 Agent 对话
              </div>
              <div className="mt-1 text-xs text-faint">
                输入消息，使用 @ 引用文件，/ 调用命令
              </div>
            </div>
          ) : null}

          <div className="space-y-5">
            {thread.messages.map((item) => (
              <MessageView key={item.key} item={item} />
            ))}

            {thread.orphanTools.length > 0 ? (
              <div className="space-y-1">
                {thread.orphanTools.map((tool) => (
                  <ToolCard key={tool.toolCallId} tool={tool} />
                ))}
              </div>
            ) : null}

            {view.retry ? (
              <div className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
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
                className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs ${
                  compactionError
                    ? "border-danger/40 bg-danger/10 text-danger"
                    : "border-accent/40 bg-accent-soft/60 text-accent"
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
              <div className="flex items-start justify-between gap-3 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2.5 text-xs text-danger">
                <div className="min-w-0">
                  <div className="font-medium">Agent 进程异常退出</div>
                  <div className="mt-0.5 break-words opacity-90">
                    {view.processExit.error}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void recoverSession(sessionId)}
                  className="flex shrink-0 items-center gap-1.5 rounded-md border border-danger/40 bg-panel px-2.5 py-1.5 text-xs font-medium text-danger transition hover:bg-danger/10"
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
          className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-line bg-elevated px-3 py-1.5 text-[11px] text-muted shadow-pop transition hover:text-ink"
        >
          <ArrowDown className="h-3 w-3" />
          回到底部
        </button>
      ) : null}
    </div>
  );
}
