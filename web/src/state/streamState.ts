import type {
  ActiveSessionState,
  ChatMessage,
  ContentPart,
  ExtensionUIRequest,
  ServerEvent,
  TurnSummary,
} from "../types/protocol";
import type { SessionMessagesPage } from "../transport/types";
import { extractToolText } from "../lib/toolFormat";

export interface ToolExecutionState {
  toolCallId: string;
  toolName: string;
  args?: unknown;
  status: "running" | "done" | "error";
  partialResult?: unknown;
  partialText?: string;
  result?: unknown;
  resultText?: string;
  isError?: boolean;
}

export interface RetryState {
  attempt: number;
  maxAttempts?: number;
  delayMs?: number;
  errorMessage?: string;
}

export interface CompactionInfo {
  reason?: string;
  errorMessage?: string;
  aborted?: boolean;
}

export interface ProcessExitState {
  error: string;
  timestamp: number;
}

export interface SessionStreamState {
  sessionId: string;
  state: ActiveSessionState | null;
  messages: ChatMessage[];
  startIndex: number;
  totalMessages: number;
  hasMore: boolean;
  loadingMore: boolean;
  turns: TurnSummary[];
  streamingMessage: ChatMessage | null;
  toolStates: Record<string, ToolExecutionState>;
  compactionInfo: CompactionInfo | null;
  retry: RetryState | null;
  processExit: ProcessExitState | null;
  pendingExtensionUI: ExtensionUIRequest | null;
  lastEventAt?: number;
}

export interface InitialStreamPagination {
  startIndex?: number;
  totalMessages?: number;
  hasMore?: boolean;
  turns?: TurnSummary[];
}

export function deriveTurnsFromMessages(
  messages: ChatMessage[],
  startIndex = 0,
): TurnSummary[] {
  const turns: TurnSummary[] = [];
  messages.forEach((msg, i) => {
    if (msg.role !== "user") return;
    const text = (msg.content ?? [])
      .filter((p): p is { type: "text"; text: string } => p.type === "text")
      .map((p) => p.text)
      .join(" ")
      .replace(/\s+/g, " ")
      .trim();
    let replyPreview = "";
    let timestamp = msg.timestamp;
    for (let j = i + 1; j < messages.length; j += 1) {
      if (messages[j].role === "user") break;
      if (messages[j].role === "assistant") {
        const reply = (messages[j].content ?? [])
          .filter((p): p is { type: "text"; text: string } => p.type === "text")
          .map((p) => p.text)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        if (reply) replyPreview = reply.slice(0, 120);
        if (!timestamp && messages[j].timestamp) {
          timestamp = messages[j].timestamp;
        }
      }
    }
    turns.push({
      index: turns.length,
      messageIndex: startIndex + i,
      messageId: msg.id,
      preview: text.slice(0, 60) || `第 ${turns.length + 1} 轮`,
      ...(replyPreview ? { replyPreview } : {}),
      ...(timestamp ? { timestamp } : {}),
    });
  });
  return turns;
}

export function cloneMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    ...(message.content
      ? { content: message.content.map((part) => ({ ...part })) }
      : {}),
  };
}

export function createInitialStreamState(
  sessionId: string,
  state: ActiveSessionState | null = null,
  messages: ChatMessage[] = [],
  pagination?: InitialStreamPagination,
): SessionStreamState {
  const cloned = messages.map(cloneMessage);
  const startIndex = pagination?.startIndex ?? 0;
  const totalMessages =
    pagination?.totalMessages ?? startIndex + cloned.length;
  const hasMore = pagination?.hasMore ?? startIndex > 0;
  const turns =
    pagination?.turns && pagination.turns.length > 0
      ? pagination.turns.map((t) => ({ ...t }))
      : deriveTurnsFromMessages(cloned, startIndex);

  return {
    sessionId,
    state: state ? { ...state } : null,
    messages: cloned,
    startIndex,
    totalMessages,
    hasMore,
    loadingMore: false,
    turns,
    streamingMessage: null,
    toolStates: {},
    compactionInfo: null,
    retry: null,
    processExit: null,
    pendingExtensionUI: normalizePendingUI(state?.pendingExtensionUI),
  };
}

/** Prepend an older page returned by GET /api/sessions/{id}/messages into the stream state. */
export function prependOlderMessages(
  current: SessionStreamState,
  page: SessionMessagesPage,
): SessionStreamState {
  const incoming = page.messages.map(cloneMessage);
  let nextMessages = current.messages;
  let nextStartIndex = current.startIndex;

  if (incoming.length > 0) {
    if (page.endIndex <= current.startIndex) {
      nextMessages = [...incoming, ...current.messages];
      nextStartIndex = page.startIndex;
    } else if (page.startIndex < current.startIndex) {
      // Overlap guard: slice only the strictly earlier prefix.
      const prefixCount = current.startIndex - page.startIndex;
      nextMessages = [...incoming.slice(0, prefixCount), ...current.messages];
      nextStartIndex = page.startIndex;
    }
  } else if (page.startIndex < current.startIndex) {
    nextStartIndex = page.startIndex;
  }

  const nextTotal = Math.max(
    current.totalMessages,
    page.totalMessages,
    nextStartIndex + nextMessages.length,
  );
  const nextTurns =
    page.turns && page.turns.length >= current.turns.length
      ? page.turns.map((t) => ({ ...t }))
      : current.turns;

  return {
    ...current,
    messages: nextMessages,
    startIndex: nextStartIndex,
    totalMessages: nextTotal,
    hasMore: page.hasMore && nextStartIndex > 0,
    loadingMore: false,
    turns: nextTurns,
  };
}

const INTERACTIVE_UI_METHODS = new Set(["confirm", "select", "input", "editor"]);

function normalizePendingUI(
  request: ExtensionUIRequest | null | undefined,
): ExtensionUIRequest | null {
  if (!request) return null;
  if (!INTERACTIVE_UI_METHODS.has(request.method)) return null;
  return request;
}

function patchSessionState(
  view: SessionStreamState,
  patch: Partial<ActiveSessionState>,
): SessionStreamState {
  if (!view.state) return view;
  return { ...view, state: { ...view.state, ...patch } };
}

function commitMessage(
  messages: ChatMessage[],
  message: ChatMessage,
): ChatMessage[] {
  if (message.id) {
    const idx = messages.findIndex((m) => m.id === message.id);
    if (idx >= 0) {
      const next = messages.slice();
      next[idx] = message;
      return next;
    }
  }
  return [...messages, message];
}

function ensureContent(message: ChatMessage): ContentPart[] {
  if (!message.content) message.content = [];
  return message.content;
}

function appendDelta(
  view: SessionStreamState,
  deltaType: NonNullable<ServerEvent["deltaType"]> | string,
  contentIndex: number,
  delta: string,
): SessionStreamState {
  const streaming: ChatMessage = view.streamingMessage
    ? cloneMessage(view.streamingMessage)
    : { role: "assistant", content: [], timestamp: Date.now() };
  const content = ensureContent(streaming);
  const idx = Math.max(0, contentIndex);

  if (deltaType === "text_delta") {
    const existing = content[idx];
    if (existing && existing.type === "text") {
      content[idx] = { ...existing, text: existing.text + delta };
    } else {
      content[idx] = { type: "text", text: delta };
    }
  } else if (deltaType === "thinking_delta") {
    const existing = content[idx];
    if (existing && existing.type === "thinking") {
      content[idx] = { ...existing, thinking: existing.thinking + delta };
    } else {
      content[idx] = { type: "thinking", thinking: delta };
    }
  } else if (deltaType === "toolcall_delta") {
    const existing = content[idx];
    if (existing && existing.type === "toolCall") {
      const prev = existing.arguments;
      const nextArgs =
        typeof prev === "string"
          ? prev + delta
          : prev === undefined || prev === null
            ? delta
            : prev;
      content[idx] = { ...existing, arguments: nextArgs };
    } else {
      content[idx] = {
        type: "toolCall",
        id: "",
        name: "",
        arguments: delta,
      };
    }
  }

  return { ...view, streamingMessage: streaming };
}

/** Pure reducer: apply one server event to a session's stream view. */
export function applyServerEvent(
  current: SessionStreamState,
  event: ServerEvent,
): SessionStreamState {
  if (
    event.sessionId &&
    current.sessionId &&
    event.sessionId !== current.sessionId
  ) {
    return current;
  }

  const base: SessionStreamState = {
    ...current,
    lastEventAt: event.type === "pong" ? current.lastEventAt : Date.now(),
  };

  switch (event.type) {
    case "session_snapshot": {
      const state = event.state ?? current.state;
      const cloned = (event.messages ?? []).map(cloneMessage);
      const snapStart = event.startIndex ?? 0;
      const currentEnd = current.startIndex + current.messages.length;

      let mergedMessages = cloned;
      let nextStartIndex = snapStart;
      // Preserve already-loaded earlier history pages when a tail snapshot arrives (e.g. WS reconnect)
      // and its range overlaps or is contiguous with our loaded prefix.
      if (
        current.messages.length > 0 &&
        snapStart > current.startIndex &&
        snapStart <= currentEnd
      ) {
        const prefixLen = snapStart - current.startIndex;
        mergedMessages = [...current.messages.slice(0, prefixLen), ...cloned];
        nextStartIndex = current.startIndex;
      }

      const totalMessages = Math.max(
        event.totalMessages ?? snapStart + cloned.length,
        nextStartIndex + mergedMessages.length,
      );
      const hasMore =
        nextStartIndex === current.startIndex && nextStartIndex < snapStart
          ? nextStartIndex > 0
          : (event.hasMore ?? nextStartIndex > 0);
      const turns =
        event.turns && event.turns.length > 0
          ? event.turns.map((t) => ({ ...t }))
          : deriveTurnsFromMessages(mergedMessages, nextStartIndex);
      return {
        ...base,
        state: state ? { ...state } : current.state,
        messages: mergedMessages,
        startIndex: nextStartIndex,
        totalMessages,
        hasMore,
        loadingMore: false,
        turns,
        streamingMessage: null,
        toolStates: {},
        compactionInfo: null,
        retry: null,
        processExit: null,
        pendingExtensionUI: normalizePendingUI(state?.pendingExtensionUI),
      };
    }

    case "state_changed": {
      if (!event.state) return base;
      const nextState = { ...event.state };
      const pending =
        nextState.pendingExtensionUI !== undefined
          ? normalizePendingUI(nextState.pendingExtensionUI)
          : current.pendingExtensionUI;
      return {
        ...base,
        state: nextState,
        pendingExtensionUI: pending,
        // A live state push implying streaming ended should clear a stuck retry.
        retry:
          nextState.isStreaming || current.retry ? current.retry : null,
      };
    }

    case "agent_start":
      return { ...patchSessionState(base, { isStreaming: true }), processExit: null };

    case "turn_start":
      return base;

    case "agent_end":
      return patchSessionState(base, { isStreaming: false });

    case "agent_settled":
      return patchSessionState(
        { ...base, retry: null },
        { isStreaming: false },
      );

    case "message_start": {
      if (!event.message) return base;
      return { ...base, streamingMessage: cloneMessage(event.message) };
    }

    case "message_delta": {
      if (
        event.deltaType === undefined ||
        event.contentIndex === undefined ||
        event.delta === undefined
      ) {
        return base;
      }
      return appendDelta(
        base,
        event.deltaType,
        event.contentIndex,
        event.delta,
      );
    }

    case "message_end": {
      if (!event.message) return base;
      const incoming = cloneMessage(event.message);
      if (
        !incoming.content &&
        current.streamingMessage &&
        current.streamingMessage.content
      ) {
        incoming.content = current.streamingMessage.content.map((p) => ({
          ...p,
        }));
      }
      const prevLen = base.messages.length;
      const nextMessages = commitMessage(base.messages, incoming);
      const appended = nextMessages.length > prevLen;
      const nextTotal = appended
        ? Math.max(base.totalMessages + 1, base.startIndex + nextMessages.length)
        : Math.max(base.totalMessages, base.startIndex + nextMessages.length);
      let nextTurns = base.turns;
      if (appended && incoming.role === "user") {
        const text = (incoming.content ?? [])
          .filter((p): p is { type: "text"; text: string } => p.type === "text")
          .map((p) => p.text)
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        nextTurns = [
          ...base.turns,
          {
            index: base.turns.length,
            messageIndex: base.startIndex + nextMessages.length - 1,
            messageId: incoming.id,
            preview: text.slice(0, 60) || `第 ${base.turns.length + 1} 轮`,
          },
        ];
      }
      return {
        ...base,
        streamingMessage: null,
        messages: nextMessages,
        totalMessages: nextTotal,
        turns: nextTurns,
      };
    }

    case "tool_start": {
      if (!event.toolCallId) return base;
      const toolCallId = event.toolCallId;
      return {
        ...base,
        toolStates: {
          ...base.toolStates,
          [toolCallId]: {
            toolCallId,
            toolName: event.toolName ?? "tool",
            args: event.args,
            status: "running",
            partialText: "",
          },
        },
      };
    }

    case "tool_update": {
      if (!event.toolCallId) return base;
      const toolCallId = event.toolCallId;
      const prev = base.toolStates[toolCallId];
      const partialText = extractToolText(event.partialResult);
      const next: ToolExecutionState = {
        toolCallId,
        toolName: event.toolName ?? prev?.toolName ?? "tool",
        args: prev?.args,
        status: prev?.status ?? "running",
        partialResult: event.partialResult,
        partialText,
        result: prev?.result,
        resultText: prev?.resultText,
        isError: prev?.isError,
      };
      return {
        ...base,
        toolStates: { ...base.toolStates, [toolCallId]: next },
      };
    }

    case "tool_end": {
      if (!event.toolCallId) return base;
      const toolCallId = event.toolCallId;
      const prev = base.toolStates[toolCallId];
      const resultText = extractToolText(event.result);
      const isError = event.isError ?? false;
      const next: ToolExecutionState = {
        toolCallId,
        toolName: event.toolName ?? prev?.toolName ?? "tool",
        args: prev?.args,
        status: isError ? "error" : "done",
        partialResult: prev?.partialResult,
        partialText: prev?.partialText,
        result: event.result,
        resultText: resultText || prev?.partialText || "",
        isError,
      };
      return {
        ...base,
        toolStates: { ...base.toolStates, [toolCallId]: next },
      };
    }

    case "compaction_start": {
      const withFlag = patchSessionState(base, { isCompacting: true });
      return {
        ...withFlag,
        compactionInfo: { reason: event.reason },
      };
    }

    case "compaction_end": {
      const withFlag = patchSessionState(base, { isCompacting: false });
      return {
        ...withFlag,
        compactionInfo: {
          reason: event.reason,
          errorMessage: event.errorMessage,
          aborted: event.aborted,
        },
      };
    }

    case "auto_retry_start":
      return {
        ...base,
        retry: {
          attempt: event.attempt ?? 1,
          maxAttempts: event.maxAttempts,
          delayMs: event.delayMs,
          errorMessage: event.errorMessage,
        },
      };

    case "auto_retry_end":
      return { ...base, retry: null };

    case "extension_ui_request": {
      if (!event.request) return base;
      if (event.request.method === "notify") return base;
      return { ...base, pendingExtensionUI: event.request };
    }

    case "process_exit": {
      const withFlag = patchSessionState(base, {
        isStreaming: false,
        isCompacting: false,
      });
      return {
        ...withFlag,
        streamingMessage: null,
        pendingExtensionUI: null,
        retry: null,
        processExit: {
          error: event.error || "Agent 进程异常退出",
          timestamp: Date.now(),
        },
      };
    }

    default:
      return base;
  }
}

/* ------------------------------------------------------------------ */
/* Derived render model                                                */
/* ------------------------------------------------------------------ */

export interface ToolCallView {
  toolCallId: string;
  toolName: string;
  args: unknown;
  status: "running" | "done" | "error";
  result?: unknown;
  outputText: string;
  partialText?: string;
  resultText: string;
  isError: boolean;
}

export interface RenderMessage {
  key: string;
  messageIndex: number;
  message: ChatMessage;
  streaming: boolean;
  toolCalls: ToolCallView[];
}

export interface ThreadView {
  messages: RenderMessage[];
  orphanTools: ToolCallView[];
}

interface ToolResultInfo {
  toolName?: string;
  result?: unknown;
  outputText: string;
  isError: boolean;
}

function buildToolCallView(
  toolCallId: string,
  toolName: string,
  args: unknown,
  resultInfo: ToolResultInfo | undefined,
  runtime: ToolExecutionState | undefined,
): ToolCallView {
  const isError =
    runtime?.isError ?? resultInfo?.isError ?? runtime?.status === "error";
  let status: ToolCallView["status"];
  if (runtime) {
    if (runtime.status === "running" && resultInfo) {
      status = resultInfo.isError ? "error" : "done";
    } else {
      status = runtime.status;
    }
  } else {
    status = resultInfo ? (resultInfo.isError ? "error" : "done") : "done";
  }

  const outputText =
    runtime?.resultText ||
    resultInfo?.outputText ||
    runtime?.partialText ||
    "";
  const partialText =
    runtime?.status === "running" ? runtime.partialText : undefined;

  return {
    toolCallId,
    toolName: toolName || runtime?.toolName || resultInfo?.toolName || "tool",
    args: args !== undefined ? args : runtime?.args,
    status,
    result: runtime?.result ?? resultInfo?.result,
    outputText,
    partialText,
    resultText: outputText,
    isError,
  };
}

/**
 * Build the conversation thread rendered by the UI:
 * - toolResult messages are folded into their matching toolCall cards
 * - runtime tool_start/update/end state is merged by toolCallId
 * - orphan tool executions (without an assistant toolCall part) are exposed
 *   separately so nothing is silently dropped.
 */
export function buildThreadView(stream: SessionStreamState): ThreadView {
  const resultByCallId = new Map<string, ToolResultInfo>();
  for (const msg of stream.messages) {
    if (msg.role === "toolResult" && msg.toolCallId) {
      resultByCallId.set(msg.toolCallId, {
        toolName: msg.toolName,
        result: msg.result,
        outputText: extractToolText(msg.result),
        isError: !!msg.isError,
      });
    }
  }

  const referenced = new Set<string>();
  const renderedMessages: RenderMessage[] = [];
  const allMessages: Array<{
    message: ChatMessage;
    streaming: boolean;
    messageIndex: number;
  }> = [];

  stream.messages.forEach((message, rawIdx) => {
    if (message.role === "toolResult") return;
    allMessages.push({
      message,
      streaming: false,
      messageIndex: stream.startIndex + rawIdx,
    });
  });
  if (stream.streamingMessage) {
    if (stream.streamingMessage.role !== "toolResult") {
      allMessages.push({
        message: stream.streamingMessage,
        streaming: true,
        messageIndex: stream.startIndex + stream.messages.length,
      });
    } else if (stream.streamingMessage.toolCallId) {
      const id = stream.streamingMessage.toolCallId;
      if (!resultByCallId.has(id)) {
        resultByCallId.set(id, {
          toolName: stream.streamingMessage.toolName,
          result: stream.streamingMessage.result,
          outputText: extractToolText(stream.streamingMessage.result),
          isError: !!stream.streamingMessage.isError,
        });
      }
    }
  }

  allMessages.forEach(({ message, streaming, messageIndex }) => {
    const toolCalls: ToolCallView[] = [];
    const content = message.content ?? [];
    content.forEach((part, contentIndex) => {
      if (part.type !== "toolCall") return;
      const toolCallId =
        part.id || `pending-tool-${messageIndex}-${contentIndex}`;
      referenced.add(part.id || toolCallId);
      const resultInfo = part.id
        ? resultByCallId.get(part.id)
        : resultByCallId.get(toolCallId);
      const runtime = part.id ? stream.toolStates[part.id] : undefined;
      toolCalls.push(
        buildToolCallView(
          part.id || toolCallId,
          part.name,
          part.arguments,
          resultInfo,
          runtime,
        ),
      );
    });
    renderedMessages.push({
      key: `${message.id ?? `${message.role}-${messageIndex}`}${streaming ? "-streaming" : ""}`,
      messageIndex,
      message,
      streaming,
      toolCalls,
    });
  });

  const orphanTools: ToolCallView[] = [];
  const orphanSeen = new Set<string>();
  for (const [id, runtime] of Object.entries(stream.toolStates)) {
    if (referenced.has(id)) continue;
    orphanSeen.add(id);
    orphanTools.push(
      buildToolCallView(
        id,
        runtime.toolName,
        runtime.args,
        resultByCallId.get(id),
        runtime,
      ),
    );
  }
  for (const [id, info] of resultByCallId.entries()) {
    if (referenced.has(id) || orphanSeen.has(id)) continue;
    orphanSeen.add(id);
    orphanTools.push(
      buildToolCallView(
        id,
        info.toolName ?? "tool",
        undefined,
        info,
        stream.toolStates[id],
      ),
    );
  }

  return { messages: renderedMessages, orphanTools };
}
