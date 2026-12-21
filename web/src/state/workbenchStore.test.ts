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
    expect(subscribe).toHaveBeenCalledWith("s-new", {
      skipSnapshot: true,
      knownTotalMessages: 0,
    });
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

  it("loads older messages contiguously and supports jumping to earlier turns", async () => {
    const getSessionMessages = vi.fn(async () => ({
      messages: [
        { id: "u-0", role: "user" as const, content: [{ type: "text" as const, text: "第一轮" }] },
        { id: "a-0", role: "assistant" as const, content: [{ type: "text" as const, text: "回复1" }] },
      ],
      startIndex: 0,
      endIndex: 2,
      totalMessages: 4,
      hasMore: false,
      turns: [
        { index: 0, messageIndex: 0, messageId: "u-0", preview: "第一轮" },
        { index: 1, messageIndex: 2, messageId: "u-1", preview: "第二轮" },
      ],
    }));

    const mockTransport = {
      getSessionMessages,
    } as unknown as AgentTransport;

    const initialView = createInitialStreamState(
      "s1",
      makeSessionState("s1"),
      [
        { id: "u-1", role: "user", content: [{ type: "text", text: "第二轮" }] },
        { id: "a-1", role: "assistant", content: [{ type: "text", text: "回复2" }] },
      ],
      {
        startIndex: 2,
        totalMessages: 4,
        hasMore: true,
        turns: [
          { index: 0, messageIndex: 0, messageId: "u-0", preview: "第一轮" },
          { index: 1, messageIndex: 2, messageId: "u-1", preview: "第二轮" },
        ],
      },
    );

    useWorkbenchStore.setState({
      transport: mockTransport,
      tabs: [{ sessionId: "s1", cwd: "/work", title: "Demo" }],
      activeTabId: "s1",
      sessions: { s1: initialView },
    });

    const ok = await useWorkbenchStore
      .getState()
      .loadOlderMessages("s1", { fromIndex: 0 });
    expect(ok).toBe(true);
    expect(getSessionMessages).toHaveBeenCalledWith("s1", {
      before: 2,
      limit: 24,
      fromIndex: 0,
    });

    const next = useWorkbenchStore.getState().sessions.s1;
    expect(next?.startIndex).toBe(0);
    expect(next?.hasMore).toBe(false);
    expect(next?.messages.map((m) => m.id)).toEqual(["u-0", "a-0", "u-1", "a-1"]);
    expect(next?.turns).toHaveLength(2);
  });

  it("loads grouped history and lazily paginates remaining sessions per project", async () => {
    const makeSummary = (id: string, cwd = "/home/projects/hot"): HistorySessionSummary => ({
      id,
      provider: "pi",
      envId: "local",
      sessionFile: `/sessions/${id}.jsonl`,
      cwd,
      title: `Session ${id}`,
      lastActivityAt: "2026-12-18T10:00:00Z",
      isActive: false,
      isRunning: false,
    });

    const listHistoryGroups = vi.fn(async () => [
      {
        envId: "local",
        cwd: "/home/projects/hot",
        sessions: [makeSummary("h1"), makeSummary("h2")],
        totalCount: 4,
        hasMore: true,
        lastActivityAt: "2026-12-18T10:00:00Z",
      },
      {
        envId: "local",
        cwd: "/home/projects/cold",
        sessions: [makeSummary("c1", "/home/projects/cold")],
        totalCount: 1,
        hasMore: false,
        lastActivityAt: "2026-12-17T10:00:00Z",
      },
    ]);
    const listHistoryPage = vi.fn(async () => ({
      sessions: [makeSummary("h3"), makeSummary("h4")],
      total: 4,
      hasMore: false,
    }));

    const mockTransport = {
      listHistoryGroups,
      listHistoryPage,
      listHistory: vi.fn(async () => []),
    } as unknown as AgentTransport;

    useWorkbenchStore.setState({ transport: mockTransport });

    await useWorkbenchStore.getState().refreshHistory();
    expect(listHistoryGroups).toHaveBeenCalledWith(5);
    expect(useWorkbenchStore.getState().historyGroups).toHaveLength(2);
    expect(useWorkbenchStore.getState().history).toHaveLength(3);

    await useWorkbenchStore
      .getState()
      .loadMoreProjectHistory("local::/home/projects/hot");
    expect(listHistoryPage).toHaveBeenCalledWith({
      envId: "local",
      cwd: "/home/projects/hot",
      offset: 2,
      limit: 50,
    });

    const hotGroup = useWorkbenchStore.getState().historyGroups[0];
    expect(hotGroup?.sessions.map((s) => s.id)).toEqual(["h1", "h2", "h3", "h4"]);
    expect(hotGroup?.hasMore).toBe(false);
    expect(hotGroup?.totalCount).toBe(4);
    expect(useWorkbenchStore.getState().history).toHaveLength(5);
  });

  it("immediately inserts a new session into sidebar historyGroups on first prompt", () => {
    const prompt = vi.fn();
    const mockTransport = {
      prompt,
      listHistoryGroups: vi.fn(async () => []),
    } as unknown as AgentTransport;

    const st = makeSessionState("s-fresh", {
      cwd: "/home/projects/pier",
      sessionFile: "",
      title: "",
      messageCount: 0,
    });
    const view = createInitialStreamState("s-fresh", st);
    view.messages = [];
    view.totalMessages = 0;

    useWorkbenchStore.setState({
      transport: mockTransport,
      tabs: [
        {
          sessionId: "s-fresh",
          cwd: "/home/projects/pier",
          title: "pier",
          provider: "pi",
          envId: "local",
        },
      ],
      activeTabId: "s-fresh",
      sessions: { "s-fresh": view },
      historyGroups: [
        {
          envId: "local",
          cwd: "/home/projects/pier",
          sessions: [
            {
              id: "old-1",
              provider: "pi",
              envId: "local",
              sessionFile: "/root/.pi/agent/sessions/old-1.jsonl",
              cwd: "/home/projects/pier",
              title: "Old session",
              lastActivityAt: "2026-12-18T00:00:00Z",
              isActive: false,
              isRunning: false,
            },
          ],
          totalCount: 1,
          hasMore: false,
          lastActivityAt: "2026-12-18T00:00:00Z",
        },
      ],
    });

    useWorkbenchStore.getState().sendMessage("s-fresh", "帮我排查登录接口报错");

    expect(prompt).toHaveBeenCalledWith("s-fresh", "帮我排查登录接口报错", undefined);
    const group = useWorkbenchStore.getState().historyGroups[0];
    expect(group?.sessions).toHaveLength(2);
    expect(group?.sessions[0]?.title).toBe("帮我排查登录接口报错");
    expect(group?.sessions[0]?.isRunning).toBe(true);
    expect(group?.totalCount).toBe(2);
    expect(useWorkbenchStore.getState().tabs[0]?.title).toBe("帮我排查登录接口报错");
  });
});
