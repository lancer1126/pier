import { describe, expect, it } from "vitest";
import type { ActiveSessionState } from "../types/protocol";
import {
  applyServerEvent,
  buildThreadView,
  createInitialStreamState,
  prependOlderMessages,
} from "./streamState";

const baseState: ActiveSessionState = {
  sessionId: "s1",
  provider: "pi",
  cwd: "/repo",
  thinkingLevel: "medium",
  isStreaming: false,
  isCompacting: false,
  messageCount: 0,
  pendingMessageCount: 0,
};

describe("streamState reducer", () => {
  it("assembles thinking/text deltas and finalizes message_end", () => {
    let view = createInitialStreamState("s1", baseState, []);
    view = applyServerEvent(view, { type: "agent_start", sessionId: "s1" });
    expect(view.state?.isStreaming).toBe(true);

    view = applyServerEvent(view, {
      type: "message_start",
      sessionId: "s1",
      message: { id: "a1", role: "assistant", content: [] },
    });

    view = applyServerEvent(view, {
      type: "message_delta",
      sessionId: "s1",
      deltaType: "thinking_delta",
      contentIndex: 0,
      delta: "先想",
    });
    view = applyServerEvent(view, {
      type: "message_delta",
      sessionId: "s1",
      deltaType: "thinking_delta",
      contentIndex: 0,
      delta: "一想",
    });
    view = applyServerEvent(view, {
      type: "message_delta",
      sessionId: "s1",
      deltaType: "text_delta",
      contentIndex: 1,
      delta: "你好",
    });
    view = applyServerEvent(view, {
      type: "message_delta",
      sessionId: "s1",
      deltaType: "text_delta",
      contentIndex: 1,
      delta: "，世界",
    });

    expect(view.streamingMessage?.content).toEqual([
      { type: "thinking", thinking: "先想一想" },
      { type: "text", text: "你好，世界" },
    ]);

    const midThread = buildThreadView(view);
    expect(midThread.messages).toHaveLength(1);
    expect(midThread.messages[0].streaming).toBe(true);
    expect(midThread.messages[0].message.content?.[1]).toEqual({
      type: "text",
      text: "你好，世界",
    });

    view = applyServerEvent(view, {
      type: "message_end",
      sessionId: "s1",
      message: {
        id: "a1",
        role: "assistant",
        content: [
          { type: "thinking", thinking: "先想一想" },
          { type: "text", text: "你好，世界" },
        ],
      },
    });
    expect(view.streamingMessage).toBeNull();
    expect(view.messages).toHaveLength(1);
    view = applyServerEvent(view, { type: "agent_settled", sessionId: "s1" });
    expect(view.state?.isStreaming).toBe(false);
  });

  it("merges streaming tool events and associates toolResult with toolCall", () => {
    let view = createInitialStreamState("s1", baseState, []);
    view = applyServerEvent(view, { type: "agent_start", sessionId: "s1" });
    view = applyServerEvent(view, {
      type: "message_start",
      sessionId: "s1",
      message: { id: "a1", role: "assistant", content: [] },
    });
    view = applyServerEvent(view, {
      type: "message_delta",
      sessionId: "s1",
      deltaType: "text_delta",
      contentIndex: 0,
      delta: "读取文件",
    });
    view = applyServerEvent(view, {
      type: "message_end",
      sessionId: "s1",
      message: {
        id: "a1",
        role: "assistant",
        content: [
          { type: "text", text: "读取文件" },
          {
            type: "toolCall",
            id: "call_1",
            name: "read",
            arguments: { path: "/repo/a.ts", offset: 1, limit: 20 },
          },
        ],
      },
    });

    view = applyServerEvent(view, {
      type: "tool_start",
      sessionId: "s1",
      toolCallId: "call_1",
      toolName: "read",
      args: { path: "/repo/a.ts" },
    });
    expect(view.toolStates.call_1.status).toBe("running");

    view = applyServerEvent(view, {
      type: "tool_update",
      sessionId: "s1",
      toolCallId: "call_1",
      partialResult: { content: [{ type: "text", text: "partial" }] },
    });
    expect(view.toolStates.call_1.partialText).toBe("partial");

    view = applyServerEvent(view, {
      type: "tool_end",
      sessionId: "s1",
      toolCallId: "call_1",
      toolName: "read",
      result: { content: [{ type: "text", text: "final file body" }] },
      isError: false,
    });
    expect(view.toolStates.call_1.status).toBe("done");

    // toolResult arrives as a standalone message and must be folded into the card.
    view = applyServerEvent(view, {
      type: "message_start",
      sessionId: "s1",
      message: {
        id: "tr1",
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        result: { content: [{ type: "text", text: "final file body" }] },
      },
    });
    view = applyServerEvent(view, {
      type: "message_end",
      sessionId: "s1",
      message: {
        id: "tr1",
        role: "toolResult",
        toolCallId: "call_1",
        toolName: "read",
        result: { content: [{ type: "text", text: "final file body" }] },
      },
    });

    const thread = buildThreadView(view);
    expect(thread.messages).toHaveLength(1);
    expect(thread.messages.every((m) => m.message.role !== "toolResult")).toBe(
      true,
    );
    const assistant = thread.messages[0];
    expect(assistant.toolCalls).toHaveLength(1);
    expect(assistant.toolCalls[0].toolCallId).toBe("call_1");
    expect(assistant.toolCalls[0].toolName).toBe("read");
    expect(assistant.toolCalls[0].status).toBe("done");
    expect(assistant.toolCalls[0].outputText).toContain("final file body");
    expect(assistant.toolCalls[0].args).toMatchObject({ path: "/repo/a.ts" });
    expect(thread.orphanTools).toHaveLength(0);
  });

  it("handles toolcall_delta and orphan tool executions", () => {
    let view = createInitialStreamState("s1", baseState, []);
    view = applyServerEvent(view, {
      type: "message_start",
      sessionId: "s1",
      message: { role: "assistant", content: [] },
    });
    view = applyServerEvent(view, {
      type: "message_delta",
      sessionId: "s1",
      deltaType: "toolcall_delta",
      contentIndex: 0,
      delta: '{"path":',
    });
    view = applyServerEvent(view, {
      type: "message_delta",
      sessionId: "s1",
      deltaType: "toolcall_delta",
      contentIndex: 0,
      delta: '"/repo/a.ts"}',
    });
    expect(view.streamingMessage?.content?.[0]).toMatchObject({
      type: "toolCall",
      arguments: '{"path":"/repo/a.ts"}',
    });

    view = applyServerEvent(view, {
      type: "tool_start",
      sessionId: "s1",
      toolCallId: "call_2",
      toolName: "bash",
      args: { command: "ls" },
    });
    view = applyServerEvent(view, {
      type: "tool_update",
      sessionId: "s1",
      toolCallId: "call_2",
      partialResult: "a.ts\n",
    });
    view = applyServerEvent(view, {
      type: "tool_end",
      sessionId: "s1",
      toolCallId: "call_2",
      result: { exitCode: 0, output: "a.ts\nb.ts\n" },
      isError: false,
    });

    const thread = buildThreadView(view);
    expect(thread.orphanTools).toHaveLength(1);
    expect(thread.orphanTools[0].toolCallId).toBe("call_2");
    expect(thread.orphanTools[0].outputText).toContain("b.ts");
  });

  it("tracks compaction, retry, extension UI and process exit state", () => {
    let view = createInitialStreamState("s1", baseState, []);
    view = applyServerEvent(view, {
      type: "compaction_start",
      sessionId: "s1",
      reason: "threshold",
    });
    expect(view.state?.isCompacting).toBe(true);
    view = applyServerEvent(view, {
      type: "compaction_end",
      sessionId: "s1",
      reason: "threshold",
    });
    expect(view.state?.isCompacting).toBe(false);

    view = applyServerEvent(view, {
      type: "auto_retry_start",
      sessionId: "s1",
      attempt: 2,
      maxAttempts: 3,
      delayMs: 1000,
      errorMessage: "rate limited",
    });
    expect(view.retry).toMatchObject({ attempt: 2, maxAttempts: 3 });
    view = applyServerEvent(view, {
      type: "auto_retry_end",
      sessionId: "s1",
      success: true,
    });
    expect(view.retry).toBeNull();

    view = applyServerEvent(view, {
      type: "extension_ui_request",
      sessionId: "s1",
      request: { id: "n1", method: "notify", message: "hello" },
    });
    expect(view.pendingExtensionUI).toBeNull();
    view = applyServerEvent(view, {
      type: "extension_ui_request",
      sessionId: "s1",
      request: { id: "c1", method: "confirm", message: "确定？" },
    });
    expect(view.pendingExtensionUI?.id).toBe("c1");

    view = applyServerEvent(view, {
      type: "process_exit",
      sessionId: "s1",
      error: "signal: killed",
    });
    expect(view.processExit?.error).toBe("signal: killed");
    expect(view.pendingExtensionUI).toBeNull();
    expect(view.state?.isStreaming).toBe(false);
  });

  it("applies session snapshot and state_changed updates", () => {
    const initial = createInitialStreamState("s1", null, []);
    const withSnapshot = applyServerEvent(initial, {
      type: "session_snapshot",
      sessionId: "s1",
      state: { ...baseState, title: "历史会话", isStreaming: true },
      messages: [
        { id: "u1", role: "user", content: [{ type: "text", text: "hi" }] },
      ],
    });
    expect(withSnapshot.messages).toHaveLength(1);
    expect(withSnapshot.state?.title).toBe("历史会话");
    expect(withSnapshot.state?.isStreaming).toBe(true);

    const updated = applyServerEvent(withSnapshot, {
      type: "state_changed",
      sessionId: "s1",
      state: { ...baseState, title: "改名后", isStreaming: false },
    });
    expect(updated.state?.title).toBe("改名后");
    expect(updated.state?.isStreaming).toBe(false);
    expect(updated.messages).toHaveLength(1);
  });

  it("prepends older message pages with stable keys and appends live user turns", () => {
    const initial = createInitialStreamState(
      "s1",
      baseState,
      [
        { role: "user", content: [{ type: "text", text: "第三轮" }] },
        { role: "assistant", content: [{ type: "text", text: "答3" }] },
      ],
      {
        startIndex: 4,
        totalMessages: 6,
        hasMore: true,
        turns: [
          { index: 0, messageIndex: 0, preview: "第一轮" },
          { index: 1, messageIndex: 2, preview: "第二轮" },
          { index: 2, messageIndex: 4, preview: "第三轮" },
        ],
      },
    );

    const beforeKeys = buildThreadView(initial).messages.map((m) => m.key);
    expect(beforeKeys).toEqual(["user-4", "assistant-5"]);

    const prepended = prependOlderMessages(initial, {
      messages: [
        { role: "user", content: [{ type: "text", text: "第二轮" }] },
        { role: "assistant", content: [{ type: "text", text: "答2" }] },
      ],
      startIndex: 2,
      endIndex: 4,
      totalMessages: 6,
      hasMore: true,
    });
    expect(prepended.startIndex).toBe(2);
    expect(prepended.hasMore).toBe(true);
    const afterKeys = buildThreadView(prepended).messages.map((m) => m.key);
    expect(afterKeys).toEqual(["user-2", "assistant-3", "user-4", "assistant-5"]);

    // New live user message appends a turn summary with global index.
    const withNewTurn = applyServerEvent(prepended, {
      type: "message_end",
      sessionId: "s1",
      message: { id: "u4", role: "user", content: [{ type: "text", text: "第四轮" }] },
    });
    expect(withNewTurn.totalMessages).toBe(7);
    expect(withNewTurn.turns).toHaveLength(4);
    expect(withNewTurn.turns[3]).toMatchObject({
      index: 3,
      messageIndex: 6,
      preview: "第四轮",
    });
  });

  it("preserves already-loaded older prefix when a tail session_snapshot arrives on WS reconnect", () => {
    const loaded = createInitialStreamState(
      "s1",
      baseState,
      [
        { id: "u0", role: "user", content: [{ type: "text", text: "第1轮" }] },
        { id: "a0", role: "assistant", content: [{ type: "text", text: "答1" }] },
        { id: "u1", role: "user", content: [{ type: "text", text: "第2轮" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "答2" }] },
      ],
      {
        startIndex: 0,
        totalMessages: 4,
        hasMore: false,
      },
    );

    // Server sends tail-only snapshot starting at index 2 with one newly finished message (index 4).
    const afterReconnect = applyServerEvent(loaded, {
      type: "session_snapshot",
      sessionId: "s1",
      state: { ...baseState, messageCount: 5 },
      startIndex: 2,
      totalMessages: 5,
      hasMore: true,
      messages: [
        { id: "u1", role: "user", content: [{ type: "text", text: "第2轮" }] },
        { id: "a1", role: "assistant", content: [{ type: "text", text: "答2" }] },
        { id: "u2", role: "user", content: [{ type: "text", text: "第3轮" }] },
      ],
      turns: [
        { index: 0, messageIndex: 0, messageId: "u0", preview: "第1轮" },
        { index: 1, messageIndex: 2, messageId: "u1", preview: "第2轮" },
        { index: 2, messageIndex: 4, messageId: "u2", preview: "第3轮" },
      ],
    });

    expect(afterReconnect.startIndex).toBe(0);
    expect(afterReconnect.hasMore).toBe(false);
    expect(afterReconnect.totalMessages).toBe(5);
    expect(afterReconnect.messages.map((m) => m.id)).toEqual([
      "u0",
      "a0",
      "u1",
      "a1",
      "u2",
    ]);
    expect(afterReconnect.turns).toHaveLength(3);
  });
});
