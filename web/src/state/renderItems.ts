import type { ContentPart } from "../types/protocol";
import type { RenderMessage, ToolCallView } from "./streamState";

export type TraceStep =
  | {
      kind: "thinking";
      id: string;
      thinking: string;
      streaming: boolean;
    }
  | {
      kind: "tool";
      id: string;
      tool: ToolCallView;
    }
  | {
      kind: "note";
      id: string;
      text: string;
    };

export interface ExecutionTrace {
  key: string;
  steps: TraceStep[];
  /** True while this turn is actively thinking or executing tools (before final reply finishes). */
  running: boolean;
  /** Epoch milliseconds when the turn started (if available from message timestamps). */
  startedAtMs?: number;
  /** Epoch milliseconds when the turn finished (if available from message timestamps). */
  endedAtMs?: number;
}

export interface TurnUsageSummary {
  provider?: string;
  model?: string;
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  totalTokens: number;
  cacheHitPercent?: number;
}

export type ThreadRenderBlock =
  | { kind: "message"; item: RenderMessage; turnUsage?: TurnUsageSummary }
  | { kind: "execution"; trace: ExecutionTrace };

function toMs(timestamp: number | undefined): number | undefined {
  if (!timestamp || !Number.isFinite(timestamp) || timestamp <= 0) {
    return undefined;
  }
  return timestamp > 1e12 ? timestamp : timestamp * 1000;
}

function hasVisibleNonTraceContent(parts: ContentPart[]): boolean {
  return parts.some(
    (p) =>
      (p.type === "text" && p.text.trim().length > 0) || p.type === "image",
  );
}

function aggregateTurnUsage(
  group: RenderMessage[],
): TurnUsageSummary | undefined {
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let totalTokens = 0;
  let provider: string | undefined;
  let model: string | undefined;
  let hasUsage = false;

  for (const item of group) {
    if (item.message.provider) provider = item.message.provider;
    if (item.message.model) model = item.message.model;
    const u = item.message.usage;
    if (!u) continue;
    const uIn = u.input ?? 0;
    const uOut = u.output ?? 0;
    const uRead = u.cacheRead ?? 0;
    const uWrite = u.cacheWrite ?? 0;
    const uTotal = u.totalTokens ?? uIn + uOut + uRead + uWrite;
    if (uTotal > 0 || uIn > 0 || uOut > 0 || uRead > 0 || uWrite > 0) {
      hasUsage = true;
      input += uIn;
      output += uOut;
      cacheRead += uRead;
      cacheWrite += uWrite;
      totalTokens += uTotal;
    }
  }

  if (!hasUsage) return undefined;
  const totalInput = input + cacheRead + cacheWrite;
  const cacheHitPercent =
    totalInput > 0 ? (cacheRead / totalInput) * 100 : undefined;

  return {
    provider,
    model,
    input,
    output,
    cacheRead,
    cacheWrite,
    totalTokens,
    cacheHitPercent,
  };
}

/**
 * Groups consecutive assistant messages within the same user turn into a single
 * DeepSeek-Harness-style ExecutionTrace (combining thinking + tool calls),
 * followed by the clean final assistant reply (text/image/error/aborted).
 */
export function groupThreadForRender(
  messages: RenderMessage[],
  orphanTools: ToolCallView[],
  isSessionStreaming: boolean,
): ThreadRenderBlock[] {
  const blocks: ThreadRenderBlock[] = [];

  let i = 0;
  let lastUserTsMs: number | undefined;

  while (i < messages.length) {
    const current = messages[i];
    if (current.message.role !== "assistant") {
      if (current.message.role === "user") {
        lastUserTsMs = toMs(current.message.timestamp);
      }
      blocks.push({ kind: "message", item: current });
      i += 1;
      continue;
    }

    // Collect a contiguous run of assistant messages belonging to the same turn.
    const groupStart = i;
    while (i < messages.length && messages[i].message.role === "assistant") {
      i += 1;
    }
    const group = messages.slice(groupStart, i);
    const isLastGroup = i === messages.length;

    const steps: TraceStep[] = [];
    const replyMessages: RenderMessage[] = [];

    group.forEach((item, groupIdx) => {
      const isLastInGroup = groupIdx === group.length - 1;
      const content = item.message.content ?? [];
      let toolIdx = 0;

      const keptParts: ContentPart[] = [];
      let hadTraceInItem = false;

      content.forEach((part, partIdx) => {
        const isLastPart = partIdx === content.length - 1;
        if (part.type === "thinking") {
          hadTraceInItem = true;
          if (part.thinking.trim() || (item.streaming && isLastPart)) {
            steps.push({
              kind: "thinking",
              id: `${item.key}-thinking-${partIdx}`,
              thinking: part.thinking,
              streaming: item.streaming && isLastPart,
            });
          }
        } else if (part.type === "toolCall") {
          hadTraceInItem = true;
          const tool = item.toolCalls[toolIdx];
          toolIdx += 1;
          if (tool) {
            steps.push({
              kind: "tool",
              id: `${item.key}-tool-${tool.toolCallId}-${partIdx}`,
              tool,
            });
          }
        } else if (part.type === "text") {
          if (isLastInGroup) {
            keptParts.push(part);
          } else if (part.text.trim()) {
            // Intermediate assistant text emitted before subsequent tool turns.
            steps.push({
              kind: "note",
              id: `${item.key}-note-${partIdx}`,
              text: part.text.trim(),
            });
          }
        } else {
          keptParts.push(part);
        }
      });

      const hasReplyPayload =
        hasVisibleNonTraceContent(keptParts) ||
        !!item.message.errorMessage ||
        item.message.stopReason === "aborted" ||
        (item.streaming && content.length === 0 && !hadTraceInItem);

      if (hasReplyPayload) {
        replyMessages.push({
          ...item,
          message: {
            ...item.message,
            content: keptParts,
          },
          toolCalls: [],
        });
      }
    });

    if (isLastGroup && orphanTools.length > 0) {
      for (const tool of orphanTools) {
        steps.push({
          kind: "tool",
          id: `orphan-${tool.toolCallId}`,
          tool,
        });
      }
    }

    if (steps.length > 0) {
      const hasRunningStep = steps.some(
        (s) =>
          (s.kind === "thinking" && s.streaming) ||
          (s.kind === "tool" && s.tool.status === "running"),
      );
      const lastReply = replyMessages[replyMessages.length - 1];
      const finalReplyStarted =
        !!lastReply && hasVisibleNonTraceContent(lastReply.message.content ?? []);
      const groupStreaming = group.some((g) => g.streaming);

      // Keep trace in "running" mode while actively thinking/running tools and before final answer text starts.
      const running =
        isLastGroup &&
        (hasRunningStep ||
          ((isSessionStreaming || groupStreaming) && !finalReplyStarted));

      const firstAssistantTs = toMs(group[0].message.timestamp);
      const lastAssistantTs = toMs(group[group.length - 1].message.timestamp);
      const startedAtMs = lastUserTsMs ?? firstAssistantTs;
      const endedAtMs = !running ? lastAssistantTs : undefined;

      blocks.push({
        kind: "execution",
        trace: {
          key: `trace-${group[0].key}`,
          steps,
          running,
          startedAtMs,
          endedAtMs,
        },
      });
    }

    const turnUsage =
      isLastGroup && isSessionStreaming
        ? undefined
        : aggregateTurnUsage(group);

    replyMessages.forEach((reply, idx) => {
      const isFinalReply = idx === replyMessages.length - 1;
      blocks.push({
        kind: "message",
        item: reply,
        ...(isFinalReply && turnUsage ? { turnUsage } : {}),
      });
    });

    // Consume lastUserTsMs for this turn so a hypothetical orphan group doesn't reuse it.
    lastUserTsMs = undefined;
  }

  // Edge case: session is running tools before any assistant message arrived.
  if (
    orphanTools.length > 0 &&
    !blocks.some((b) => b.kind === "execution")
  ) {
    blocks.push({
      kind: "execution",
      trace: {
        key: `trace-orphan-${orphanTools[0].toolCallId}`,
        steps: orphanTools.map((tool) => ({
          kind: "tool",
          id: `orphan-${tool.toolCallId}`,
          tool,
        })),
        running:
          isSessionStreaming ||
          orphanTools.some((t) => t.status === "running"),
        startedAtMs: lastUserTsMs,
      },
    });
  }

  return blocks;
}
