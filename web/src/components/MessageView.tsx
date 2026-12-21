import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Check, Copy, Database } from "lucide-react";
import type { ContentPart } from "../types/protocol";
import type { RenderMessage } from "../state/streamState";
import type { TurnUsageSummary } from "../state/renderItems";
import { copyText } from "../lib/clipboard";
import { formatMessageTime, formatTokens } from "../lib/format";
import { Markdown } from "./Markdown";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolCard } from "./ToolCard";

function formatCompactTok(n: number): string {
  const s = formatTokens(n);
  return s.toUpperCase();
}

function formatModelDisplay(provider?: string, model?: string): string {
  if (!model) return provider || "—";
  if (!provider) return model;
  if (model.startsWith(`${provider}/`)) return model;
  return `${provider}/${model}`;
}

function TurnUsageBadge({ usage }: { usage: TurnUsageSummary }) {
  const [pinned, setPinned] = useState(false);
  const [hovered, setHovered] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const open = pinned || hovered;

  useEffect(() => {
    if (!pinned) return;
    const onDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setPinned(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setPinned(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [pinned]);

  const modelLabel = formatModelDisplay(usage.provider, usage.model);

  return (
    <div
      ref={rootRef}
      className="relative"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        onClick={() => setPinned((v) => !v)}
        className={`flex items-center gap-1.5 rounded-lg px-2 py-1 text-[11.5px] transition-colors duration-150 ${
          open
            ? "bg-hover text-ink"
            : "text-faint hover:bg-hover hover:text-ink"
        }`}
      >
        <Database className="h-3 w-3 shrink-0" />
        <span className="tabular-nums">
          {formatCompactTok(usage.totalTokens)} tok
        </span>
      </button>

      {open ? (
        <div className="absolute bottom-full left-0 z-30 pb-2">
          <div className="w-[300px] rounded-2xl border border-line bg-canvas p-4 text-[12.5px] shadow-pop">
            <div className="flex items-center justify-between gap-3 pb-3">
              <span className="flex items-center gap-1.5 font-medium text-ink">
                <Database className="h-3.5 w-3.5 text-ink/80" />
                本轮用量
              </span>
              <span className="font-medium tabular-nums text-ink">
                {usage.totalTokens.toLocaleString()} tok
              </span>
            </div>

            <div className="space-y-2 border-t border-line/70 pt-3 text-[12px]">
              <div className="flex items-center justify-between gap-3">
                <span className="shrink-0 text-muted">提供方 / 模型</span>
                <span className="truncate font-mono text-[11.5px] text-muted" title={modelLabel}>
                  {modelLabel}
                </span>
              </div>
              {usage.cacheHitPercent !== undefined ? (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-muted">缓存命中</span>
                  <span className="tabular-nums text-muted">
                    {usage.cacheHitPercent.toFixed(1)}%
                  </span>
                </div>
              ) : null}
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">未缓存输入</span>
                <span className="tabular-nums text-muted">
                  {usage.input.toLocaleString()} tok
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">缓存读取</span>
                <span className="tabular-nums text-muted">
                  {usage.cacheRead.toLocaleString()} tok
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">缓存写入</span>
                <span className="tabular-nums text-muted">
                  {usage.cacheWrite.toLocaleString()} tok
                </span>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-muted">输出</span>
                <span className="tabular-nums text-muted">
                  {usage.output.toLocaleString()} tok
                </span>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function UserImages({ parts }: { parts: ContentPart[] }) {
  const images = parts.filter(
    (
      part,
    ): part is { type: "image"; data?: string; mimeType: string; path?: string } =>
      part.type === "image",
  );
  if (images.length === 0) return null;
  return (
    <div className="mb-2 flex flex-wrap gap-2">
      {images.map((img, idx) =>
        img.data ? (
          <img
            key={idx}
            src={`data:${img.mimeType};base64,${img.data}`}
            alt={img.path || `图片 ${idx + 1}`}
            className="max-h-40 max-w-[240px] rounded-xl border border-line object-cover"
          />
        ) : (
          <span
            key={idx}
            className="rounded-md border border-line bg-canvas px-2 py-1 font-mono text-[11px] text-muted"
          >
            {img.path || `[${img.mimeType}]`}
          </span>
        ),
      )}
    </div>
  );
}

const USER_BUBBLE_MAX_HEIGHT = 260;

function UserPromptBubble({
  parts,
  text,
}: {
  parts: ContentPart[];
  text: string;
}) {
  const contentRef = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  const [expanded, setExpanded] = useState(false);

  useLayoutEffect(() => {
    const el = contentRef.current;
    if (!el) return;
    setOverflows(el.scrollHeight > USER_BUBBLE_MAX_HEIGHT + 4);
  }, [text, parts]);

  const handleToggle = () => {
    if (!overflows) return;
    const sel = window.getSelection?.()?.toString();
    if (sel && sel.length > 0) return;
    setExpanded((v) => !v);
  };

  return (
    <div
      onClick={handleToggle}
      role={overflows ? "button" : undefined}
      tabIndex={overflows ? 0 : undefined}
      onKeyDown={(e) => {
        if (overflows && (e.key === "Enter" || e.key === " ")) {
          e.preventDefault();
          setExpanded((v) => !v);
        }
      }}
      title={overflows ? (expanded ? "点击收起" : "点击展开") : undefined}
      className={`group relative max-w-[85%] overflow-hidden rounded-2xl border border-blue-200/70 bg-blue-50 px-4 py-2.5 text-[14px] leading-6 text-ink transition-all duration-150 hover:border-blue-300/90 hover:bg-blue-100/70 hover:shadow-sm dark:border-blue-800/45 dark:bg-blue-950/55 dark:hover:border-blue-700/70 dark:hover:bg-blue-950/80 ${
        overflows ? "cursor-pointer" : ""
      }`}
    >
      <div
        ref={contentRef}
        style={
          overflows && !expanded
            ? { maxHeight: USER_BUBBLE_MAX_HEIGHT }
            : undefined
        }
        className={overflows && !expanded ? "overflow-hidden" : undefined}
      >
        <UserImages parts={parts} />
        {text ? (
          <div className="whitespace-pre-wrap break-words">{text}</div>
        ) : null}
      </div>

      {overflows && !expanded ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-end justify-center bg-gradient-to-t from-blue-50 via-blue-50/90 to-transparent pb-1.5 pt-8 text-[11px] text-muted transition-colors duration-150 group-hover:from-blue-100/90 group-hover:via-blue-100/75 group-hover:text-ink dark:from-blue-950/95 dark:via-blue-950/80 dark:group-hover:from-blue-950 dark:group-hover:via-blue-950/90">
          点击展开
        </div>
      ) : null}
    </div>
  );
}

export function MessageView({
  item,
  turnIndex,
  turnUsage,
}: {
  item: RenderMessage;
  turnIndex?: number;
  turnUsage?: TurnUsageSummary;
}) {
  const { message, streaming, toolCalls } = item;
  const [copied, setCopied] = useState(false);

  if (message.role === "user") {
    const content = message.content ?? [];
    const text = content
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("");
    const timeLabel = formatMessageTime(message.timestamp);
    const onCopyPrompt = async () => {
      if (!text) return;
      const ok = await copyText(text);
      if (!ok) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    };
    return (
      <div
        data-turn-index={turnIndex !== undefined ? String(turnIndex) : undefined}
        className="flex flex-col items-end scroll-mt-4"
      >
        <UserPromptBubble parts={content} text={text} />
        {timeLabel || text ? (
          <div className="mt-1 flex items-center justify-end gap-1.5 pr-1 text-faint">
            {timeLabel ? (
              <span className="text-[11px] tabular-nums">{timeLabel}</span>
            ) : null}
            {text ? (
              <button
                type="button"
                onClick={onCopyPrompt}
                title={copied ? "已复制" : "复制提问"}
                aria-label="复制提问"
                className="flex h-6 w-6 items-center justify-center rounded-full text-faint transition-colors duration-150 hover:bg-hover hover:text-ink"
              >
                {copied ? (
                  <Check className="h-3 w-3 text-success" />
                ) : (
                  <Copy className="h-3 w-3" />
                )}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  }

  if (message.role === "bashExecution") {
    const status = message.cancelled
      ? "done"
      : message.exitCode !== undefined &&
          message.exitCode !== null &&
          message.exitCode !== 0
        ? "error"
        : "done";
    const outputText = message.output ?? "";
    return (
      <div>
        <ToolCard
          tool={{
            toolCallId: `bash-${message.timestamp ?? item.key}`,
            toolName: "bash",
            args: { command: message.command ?? "" },
            status,
            result: {
              exitCode: message.exitCode ?? null,
              output: outputText,
            },
            outputText,
            resultText: outputText,
            isError: status === "error",
            partialText: undefined,
          }}
        />
      </div>
    );
  }

  if (message.role === "custom") {
    const content = message.content ?? [];
    return (
      <div className="rounded-xl border border-line/80 bg-subtle/50 px-4 py-3">
        {content.map((part, index) => {
          if (part.type === "text") {
            return <Markdown key={index} content={part.text} />;
          }
          if (part.type === "thinking") {
            return <ThinkingBlock key={index} thinking={part.thinking} />;
          }
          return null;
        })}
      </div>
    );
  }

  // assistant
  const content = message.content ?? [];
  let toolIdx = 0;
  const nodes: ReactNode[] = [];
  const plainTextChunks: string[] = [];

  content.forEach((part, index) => {
    const isLast = index === content.length - 1;
    if (part.type === "text") {
      if (part.text) {
        plainTextChunks.push(part.text);
        nodes.push(
          <div key={`text-${index}`}>
            <Markdown content={part.text} />
            {streaming && isLast ? (
              <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-ink/70 align-baseline" />
            ) : null}
          </div>,
        );
      }
    } else if (part.type === "thinking") {
      nodes.push(
        <ThinkingBlock
          key={`thinking-${index}`}
          thinking={part.thinking}
          streaming={streaming && isLast}
        />,
      );
    } else if (part.type === "image") {
      nodes.push(
        <img
          key={`image-${index}`}
          src={
            part.data
              ? `data:${part.mimeType};base64,${part.data}`
              : undefined
          }
          alt={part.path || "图片"}
          className="my-2 max-h-56 rounded-xl border border-line"
        />,
      );
    } else if (part.type === "toolCall") {
      const tool = toolCalls[toolIdx];
      toolIdx += 1;
      if (tool) {
        nodes.push(
          <ToolCard key={`tool-${tool.toolCallId}-${index}`} tool={tool} />,
        );
      }
    }
  });

  if (content.length === 0 && streaming) {
    nodes.push(
      <div
        key="empty-streaming"
        className="flex items-center gap-2 py-1 text-xs text-muted"
      >
        <span className="flex gap-1">
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:-0.2s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted [animation-delay:-0.1s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-muted" />
        </span>
        正在生成…
      </div>,
    );
  }

  const fullText = plainTextChunks.join("\n\n").trim();
  const replyTime = formatMessageTime(message.timestamp);
  const showFooter = !streaming && (fullText.length > 0 || !!turnUsage);

  const onCopyReply = async () => {
    if (!fullText) return;
    const ok = await copyText(fullText);
    if (!ok) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="space-y-1.5">
      {nodes}
      {message.errorMessage ? (
        <div className="mt-2 rounded-xl border border-danger/40 bg-danger/10 px-3.5 py-2 text-xs text-danger">
          {message.errorMessage}
        </div>
      ) : null}
      {message.stopReason === "aborted" && !message.errorMessage ? (
        <div className="text-[11px] text-faint">已中断</div>
      ) : null}
      {showFooter ? (
        <div className="flex flex-wrap items-center gap-2 pt-1.5 text-faint">
          {fullText ? (
            <button
              type="button"
              onClick={onCopyReply}
              title={copied ? "已复制" : "复制回复"}
              aria-label="复制回复"
              className="flex h-7 w-7 items-center justify-center rounded-full text-faint transition-colors duration-150 hover:bg-hover hover:text-ink"
            >
              {copied ? (
                <Check className="h-3.5 w-3.5 text-success" />
              ) : (
                <Copy className="h-3.5 w-3.5" />
              )}
            </button>
          ) : null}
          {turnUsage ? <TurnUsageBadge usage={turnUsage} /> : null}
          {replyTime ? (
            <span className="text-[11.5px] tabular-nums text-faint">
              {replyTime}
            </span>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
