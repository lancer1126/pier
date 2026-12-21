import { describe, expect, it } from "vitest";
import type { RenderMessage, ToolCallView } from "./streamState";
import { groupThreadForRender } from "./renderItems";

function makeTool(
  id: string,
  toolName: string,
  status: ToolCallView["status"] = "done",
): ToolCallView {
  return {
    toolCallId: id,
    toolName,
    args: { path: "docs/design/business.md" },
    status,
    outputText: "ok",
    resultText: "ok",
    isError: status === "error",
  };
}

describe("groupThreadForRender", () => {
  it("merges consecutive assistant thinking and tool calls into one ExecutionTrace followed by final reply", () => {
    const messages: RenderMessage[] = [
      {
        key: "u-0",
        messageIndex: 0,
        streaming: false,
        toolCalls: [],
        message: {
          id: "u-0",
          role: "user",
          timestamp: 1_700_000_000_000,
          content: [{ type: "text", text: "分析一下业务设计" }],
        },
      },
      {
        key: "a-1",
        messageIndex: 1,
        streaming: false,
        toolCalls: [makeTool("t1", "read")],
        message: {
          id: "a-1",
          role: "assistant",
          provider: "deepseek-official",
          model: "deepseek-flash",
          usage: {
            input: 50000,
            output: 5000,
            cacheRead: 400000,
            cacheWrite: 0,
            totalTokens: 455000,
          },
          timestamp: 1_700_000_010_000,
          content: [
            { type: "thinking", thinking: "Need to inspect business.md" },
            { type: "toolCall", id: "t1", name: "read", arguments: {} },
          ],
        },
      },
      {
        key: "a-2",
        messageIndex: 2,
        streaming: false,
        toolCalls: [makeTool("t2", "bash", "error")],
        message: {
          id: "a-2",
          role: "assistant",
          provider: "deepseek-official",
          model: "deepseek-flash",
          usage: {
            input: 35157,
            output: 6640,
            cacheRead: 449408,
            cacheWrite: 0,
            totalTokens: 491205,
          },
          timestamp: 1_700_000_040_000,
          content: [
            { type: "thinking", thinking: "Try running command" },
            { type: "toolCall", id: "t2", name: "bash", arguments: {} },
          ],
        },
      },
      {
        key: "a-3",
        messageIndex: 3,
        streaming: false,
        toolCalls: [],
        message: {
          id: "a-3",
          role: "assistant",
          provider: "deepseek-official",
          model: "deepseek-flash",
          timestamp: 1_700_000_131_000,
          content: [
            { type: "thinking", thinking: "Ready to summarize" },
            { type: "text", text: "我读了设计文档，结论如下。" },
          ],
        },
      },
    ];

    const blocks = groupThreadForRender(messages, [], false);
    expect(blocks).toHaveLength(3);
    expect(blocks[0].kind).toBe("message");
    expect(blocks[1].kind).toBe("execution");
    expect(blocks[2].kind).toBe("message");

    if (blocks[1].kind === "execution") {
      expect(blocks[1].trace.running).toBe(false);
      expect(blocks[1].trace.steps.map((s) => s.kind)).toEqual([
        "thinking",
        "tool",
        "thinking",
        "tool",
        "thinking",
      ]);
      expect(blocks[1].trace.startedAtMs).toBe(1_700_000_000_000);
      expect(blocks[1].trace.endedAtMs).toBe(1_700_000_131_000);
    }
    if (blocks[2].kind === "message") {
      expect(blocks[2].item.message.content).toEqual([
        { type: "text", text: "我读了设计文档，结论如下。" },
      ]);
      expect(blocks[2].turnUsage).toBeDefined();
      expect(blocks[2].turnUsage?.totalTokens).toBe(946205);
      expect(blocks[2].turnUsage?.input).toBe(85157);
      expect(blocks[2].turnUsage?.cacheRead).toBe(849408);
      expect(blocks[2].turnUsage?.output).toBe(11640);
      expect(blocks[2].turnUsage?.cacheHitPercent).toBeCloseTo(90.9, 1);
    }
  });

  it("keeps ExecutionTrace running while tools are active, then completes once final text streams", () => {
    const runningMessages: RenderMessage[] = [
      {
        key: "a-1",
        messageIndex: 1,
        streaming: false,
        toolCalls: [makeTool("t1", "read", "running")],
        message: {
          id: "a-1",
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Inspecting..." },
            { type: "toolCall", id: "t1", name: "read", arguments: {} },
          ],
        },
      },
    ];
    const runningBlocks = groupThreadForRender(runningMessages, [], true);
    expect(runningBlocks).toHaveLength(1);
    expect(runningBlocks[0].kind).toBe("execution");
    if (runningBlocks[0].kind === "execution") {
      expect(runningBlocks[0].trace.running).toBe(true);
    }

    const replyingMessages: RenderMessage[] = [
      {
        key: "a-1",
        messageIndex: 1,
        streaming: false,
        toolCalls: [makeTool("t1", "read", "done")],
        message: {
          id: "a-1",
          role: "assistant",
          content: [
            { type: "thinking", thinking: "Inspecting..." },
            { type: "toolCall", id: "t1", name: "read", arguments: {} },
          ],
        },
      },
      {
        key: "a-2-streaming",
        messageIndex: 2,
        streaming: true,
        toolCalls: [],
        message: {
          id: "a-2",
          role: "assistant",
          content: [{ type: "text", text: "结论是…" }],
        },
      },
    ];
    const replyingBlocks = groupThreadForRender(replyingMessages, [], true);
    expect(replyingBlocks).toHaveLength(2);
    expect(replyingBlocks[0].kind).toBe("execution");
    if (replyingBlocks[0].kind === "execution") {
      expect(replyingBlocks[0].trace.running).toBe(false);
    }
  });

  it("does not emit ExecutionTrace for plain text assistant replies", () => {
    const messages: RenderMessage[] = [
      {
        key: "a-1",
        messageIndex: 1,
        streaming: false,
        toolCalls: [],
        message: {
          id: "a-1",
          role: "assistant",
          content: [{ type: "text", text: "直接回答" }],
        },
      },
    ];
    const blocks = groupThreadForRender(messages, [], false);
    expect(blocks).toHaveLength(1);
    expect(blocks[0].kind).toBe("message");
  });
});
