import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTransport } from "../transport/types";
import type { ActiveSessionState, HistorySessionSummary } from "../types/protocol";
import { createInitialStreamState } from "./streamState";
import { resetWorkbenchStore, useWorkbenchStore } from "./workbenchStore";

function makeSessionState(sessionId: string, overrides: Partial<ActiveSessionState> = {}): ActiveSessionState {
  return {
    sessionId,
    provider: "pi",
    cwd: "/home/projects/pier",
    sessionFile: "/root/.pi/agent/sessions/s1.jsonl",
    title: "Demo",
    thinkingLevel: "medium",
    isStreaming: false,
    isCompacting: false,
    messageCount: 1,
    pendingMessageCount: 0,
    ...overrides,
  };
}

describe("workbenchStore session lifecycle and ack recovery", () => {
  beforeEach(() => {
    resetWorkbenchStore();
  });

  it("marks session exited on missing-session ack error and recovers on openHistorySession", async () => {
    const openSession = vi.fn(async () => ({
      state: makeSessionState("s-new"),
      messages: [],
    }));
    const subscribe = vi.fn();
    const unsubscribe = vi.fn();
    const listHistory = vi.fn(async () => []);

    const mockTransport = {
      openSession,
      subscribe,
      unsubscribe,
      listHistory,
    } as unknown as AgentTransport;

    const summary: HistorySessionSummary = {
      id: "hist-1",
      provider: "pi",
      sessionFile: "/root/.pi/agent/sessions/s1.jsonl",
      cwd: "/home/projects/pier",
      title: "Demo",
      lastActivityAt: "2026-12-18T00:00:00Z",
      isActive: true,
      isRunning: false,
    };

    const view = createInitialStreamState("s-old", makeSessionState("s-old"));
    useWorkbenchStore.setState({
      transport: mockTransport,
      tabs: [
        {
          sessionId: "s-old",
          cwd: summary.cwd,
          title: summary.title,
          sessionFile: summary.sessionFile,
          provider: "pi",
          historyId: summary.id,
        },
      ],
      activeTabId: "s-old",
      sessions: { "s-old": view },
      history: [summary],
    });

    // Receiving error ack for recycled/missing session marks it exited and adds error toast.
    useWorkbenchStore.getState().handleServerEvent({
      type: "ack",
      reqId: "req_1",
      sessionId: "s-old",
      ok: false,
      error: "active session not found",
    });

    const afterAck = useWorkbenchStore.getState();
    expect(afterAck.sessions["s-old"]?.processExit).not.toBeNull();
    expect(afterAck.toasts.some((t) => t.message.includes("active session not found"))).toBe(true);

    // Clicking the same history session recovers via openSession instead of failing subscribe.
    await useWorkbenchStore.getState().openHistorySession(summary);
    expect(openSession).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalledWith("s-old");
    expect(subscribe).toHaveBeenCalledWith("s-new");
    expect(useWorkbenchStore.getState().activeTabId).toBe("s-new");
  });

  it("clears history isActive when process_exit arrives", () => {
    const summary: HistorySessionSummary = {
      id: "hist-1",
      provider: "pi",
      sessionFile: "/root/.pi/agent/sessions/s1.jsonl",
      cwd: "/home/projects/pier",
      title: "Demo",
      lastActivityAt: "2026-12-18T00:00:00Z",
      isActive: true,
      isRunning: true,
    };
    useWorkbenchStore.setState({
      tabs: [
        {
          sessionId: "s1",
          cwd: summary.cwd,
          title: summary.title,
          sessionFile: summary.sessionFile,
          provider: "pi",
          historyId: summary.id,
        },
      ],
      sessions: { s1: createInitialStreamState("s1", makeSessionState("s1", { isStreaming: true })) },
      history: [summary],
    });

    useWorkbenchStore.getState().handleServerEvent({
      type: "process_exit",
      sessionId: "s1",
      error: "session recycled after idle timeout",
    });

    const st = useWorkbenchStore.getState();
    expect(st.sessions.s1?.processExit).not.toBeNull();
    expect(st.history[0]?.isActive).toBe(false);
    expect(st.history[0]?.isRunning).toBe(false);
  });
});
