import type { ReactNode } from "react";
import type { ContentPart } from "../types/protocol";
import type { RenderMessage } from "../state/streamState";
import { Markdown } from "./Markdown";
import { ThinkingBlock } from "./ThinkingBlock";
import { ToolCard } from "./ToolCard";

function UserImages({ parts }: { parts: ContentPart[] }) {
  const images = parts.filter(
    (part): part is { type: "image"; data?: string; mimeType: string; path?: string } =>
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
            className="max-h-40 max-w-[240px] rounded-lg border border-line object-cover"
          />
        ) : (
          <span
            key={idx}
            className="rounded border border-line bg-elevated px-2 py-1 font-mono text-[11px] text-muted"
          >
            {img.path || `[${img.mimeType}]`}
          </span>
        ),
      )}
    </div>
  );
}

export function MessageView({ item }: { item: RenderMessage }) {
  const { message, streaming, toolCalls } = item;

  if (message.role === "user") {
    const content = message.content ?? [];
    const text = content
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join("");
    return (
      <div className="flex justify-end">
        <div className="max-w-[88%] rounded-xl border border-line bg-panel px-4 py-2.5 text-[14px] leading-6 text-ink shadow-soft">
          <UserImages parts={content} />
          {text ? (
            <div className="whitespace-pre-wrap break-words">{text}</div>
          ) : null}
        </div>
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
      <div className="rounded-lg border border-line/80 bg-panel/50 px-4 py-3">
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

  content.forEach((part, index) => {
    const isLast = index === content.length - 1;
    if (part.type === "text") {
      if (part.text) {
        nodes.push(
          <div key={`text-${index}`}>
            <Markdown content={part.text} />
            {streaming && isLast ? (
              <span className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse rounded-sm bg-accent align-baseline" />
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
          className="my-2 max-h-56 rounded-lg border border-line"
        />,
      );
    } else if (part.type === "toolCall") {
      const tool = toolCalls[toolIdx];
      toolIdx += 1;
      if (tool) {
        nodes.push(<ToolCard key={`tool-${tool.toolCallId}-${index}`} tool={tool} />);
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
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent [animation-delay:-0.2s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent [animation-delay:-0.1s]" />
          <span className="h-1.5 w-1.5 animate-bounce rounded-full bg-accent" />
        </span>
        正在生成…
      </div>,
    );
  }

  return (
    <div className="space-y-1">
      {nodes}
      {message.errorMessage ? (
        <div className="mt-2 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs text-danger">
          {message.errorMessage}
        </div>
      ) : null}
      {message.stopReason === "aborted" && !message.errorMessage ? (
        <div className="text-[11px] text-faint">已中断</div>
      ) : null}
    </div>
  );
}
