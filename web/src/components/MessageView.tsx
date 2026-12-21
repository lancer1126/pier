import { useState, type ReactNode } from "react";
import { Check, Copy } from "lucide-react";
import type { ContentPart } from "../types/protocol";
import type { RenderMessage } from "../state/streamState";
import { copyText } from "../lib/clipboard";
import { formatMessageTime } from "../lib/format";
import { Markdown } from "./Markdown";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolCard } from "./ToolCard";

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

export function MessageView({
  item,
  turnIndex,
}: {
  item: RenderMessage;
  turnIndex?: number;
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
        <div className="max-w-[85%] rounded-2xl border border-blue-200/70 bg-blue-50 px-4 py-2.5 text-[14px] leading-6 text-ink dark:border-blue-800/45 dark:bg-blue-950/55">
          <UserImages parts={content} />
          {text ? (
            <div className="whitespace-pre-wrap break-words">{text}</div>
          ) : null}
        </div>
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
  const showFooter = !streaming && fullText.length > 0;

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
        <div className="flex items-center gap-2.5 pt-1 text-faint">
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
        </div>
      ) : null}
    </div>
  );
}
