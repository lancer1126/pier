import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "../types/protocol";
import { HttpWsTransport } from "./httpWsTransport";

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  url: string;
  sent: string[] = [];
  readyState = 0;
  closed = false;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ type: "close" } as CloseEvent);
  }

  simulateOpen() {
    this.readyState = 1;
    this.onopen?.({ type: "open" } as Event);
  }

  simulateClose() {
    this.readyState = 3;
    this.onclose?.({ type: "close" } as CloseEvent);
  }

  simulateMessage(payload: unknown) {
    this.onmessage?.({
      data: typeof payload === "string" ? payload : JSON.stringify(payload),
    } as MessageEvent);
  }

  sentFrames(): Array<Record<string, unknown>> {
    return this.sent.map(
      (line) => JSON.parse(line) as Record<string, unknown>,
    );
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

function headerOf(
  init: RequestInit | undefined,
  name: string,
): string | undefined {
  const headers = init?.headers as Record<string, string> | undefined;
  if (!headers) return undefined;
  return headers[name] ?? headers[name.toLowerCase()];
}

async function waitFor(predicate: () => boolean, timeout = 200): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeout) {
      throw new Error("waitFor timeout");
    }
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
}

describe("HttpWsTransport", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    MockWebSocket.instances = [];
    document.head.querySelectorAll('meta[name="pier-token"]').forEach((el) => {
      el.remove();
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.fetch = originalFetch;
  });

  it("bootstraps token when meta is empty and injects auth headers on REST calls", async () => {
    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/bootstrap")) {
          return jsonResponse({
            token: "boot-token",
            distro: "Ubuntu",
            homeDir: "/home/dev",
            defaultWorkspaces: ["/home/dev/proj"],
          });
        }
        if (url.includes("/api/sessions/history")) {
          expect(headerOf(init, "Authorization")).toBe("Bearer boot-token");
          return jsonResponse({ sessions: [] });
        }
        if (url.includes("/api/sessions/open")) {
          expect(init?.method).toBe("POST");
          expect(headerOf(init, "Authorization")).toBe("Bearer boot-token");
          expect(JSON.parse(String(init?.body))).toMatchObject({
            cwd: "/home/dev/proj",
          });
          return jsonResponse({
            state: {
              sessionId: "s1",
              provider: "pi",
              cwd: "/home/dev/proj",
              thinkingLevel: "medium",
              isStreaming: false,
              isCompacting: false,
              messageCount: 0,
              pendingMessageCount: 0,
            },
            messages: [],
          });
        }
        if (url.includes("/api/workspaces/files")) {
          expect(headerOf(init, "Authorization")).toBe("Bearer boot-token");
          return jsonResponse({ files: ["src/a.ts"] });
        }
        if (url.includes("/api/sessions/s1") && init?.method === "DELETE") {
          return jsonResponse({ ok: true });
        }
        throw new Error(`unexpected fetch ${url}`);
      },
    );

    const transport = new HttpWsTransport({
      baseUrl: "http://127.0.0.1:19520",
      fetchImpl: fetchMock as unknown as typeof fetch,
      WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
      documentRef: document,
    });

    const bootstrap = await transport.getBootstrap();
    expect(bootstrap).toEqual({
      token: "boot-token",
      distro: "Ubuntu",
      homeDir: "/home/dev",
      defaultWorkspaces: ["/home/dev/proj"],
    });

    const history = await transport.listHistory("/home/dev/proj", 10);
    expect(history).toEqual([]);
    const historyCall = fetchMock.mock.calls.find(([url]) =>
      String(url).includes("/api/sessions/history"),
    );
    expect(String(historyCall?.[0])).toContain("cwd=%2Fhome%2Fdev%2Fproj");
    expect(String(historyCall?.[0])).toContain("limit=10");

    const opened = await transport.openSession({ cwd: "/home/dev/proj" });
    expect(opened.state.sessionId).toBe("s1");

    const files = await transport.searchFiles("/home/dev/proj", "a.ts");
    expect(files).toEqual(["src/a.ts"]);

    await transport.closeSession("s1");

    transport.connect();
    await waitFor(() => MockWebSocket.instances.length === 1);
    const ws = MockWebSocket.instances[0];
    expect(ws.url).toBe("ws://127.0.0.1:19520/ws?token=boot-token");
    transport.dispose();
  });

  it("prefers the meta token and still fetches bootstrap metadata with auth", async () => {
    const meta = document.createElement("meta");
    meta.setAttribute("name", "pier-token");
    meta.setAttribute("content", "meta-token");
    document.head.appendChild(meta);

    const fetchMock = vi.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/api/bootstrap")) {
          expect(headerOf(init, "Authorization")).toBe("Bearer meta-token");
          return jsonResponse({
            distro: "Debian",
            homeDir: "/home/meta",
            defaultWorkspaces: [],
          });
        }
        if (url.includes("/api/sessions/history")) {
          expect(headerOf(init, "Authorization")).toBe("Bearer meta-token");
          return jsonResponse({ sessions: [] });
        }
        throw new Error(`unexpected fetch ${url}`);
      },
    );

    const transport = new HttpWsTransport({
      baseUrl: "http://127.0.0.1:19520",
      fetchImpl: fetchMock as unknown as typeof fetch,
      WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
      documentRef: document,
    });

    // REST call before getBootstrap should use meta token without hitting bootstrap.
    await transport.listHistory();
    expect(
      fetchMock.mock.calls.some(([url]) =>
        String(url).endsWith("/api/bootstrap"),
      ),
    ).toBe(false);

    const bootstrap = await transport.getBootstrap();
    expect(bootstrap.token).toBe("meta-token");
    expect(bootstrap.distro).toBe("Debian");
    expect(bootstrap.homeDir).toBe("/home/meta");
    transport.dispose();
  });

  it("reconnects with backoff, re-subscribes tabs, handles commands and events", async () => {
    const events: ServerEvent[] = [];
    const statuses: string[] = [];

    const transport = new HttpWsTransport({
      baseUrl: "http://127.0.0.1:19520",
      fetchImpl: vi.fn(async () =>
        jsonResponse({ token: "t-1", distro: "Ubuntu", homeDir: "/h" }),
      ) as unknown as typeof fetch,
      WebSocketImpl: MockWebSocket as unknown as typeof WebSocket,
      documentRef: document,
      reconnectBaseMs: 5,
      reconnectMaxMs: 20,
      pingIntervalMs: 20,
    });
    transport.onEvent((event) => events.push(event));
    transport.onConnectionChange((status) => statuses.push(status));

    transport.connect();
    await waitFor(() => MockWebSocket.instances.length === 1);
    const ws1 = MockWebSocket.instances[0];
    expect(ws1.url).toBe("ws://127.0.0.1:19520/ws?token=t-1");

    ws1.simulateOpen();
    await waitFor(() => statuses.includes("connected"));

    // subscribe before and after open
    transport.subscribe("s1");
    transport.subscribe("s2");
    expect(ws1.sentFrames()).toContainEqual(
      expect.objectContaining({
        type: "subscribe",
        sessionId: "s1",
        reqId: expect.stringMatching(/^req_\d+$/),
      }),
    );
    expect(ws1.sentFrames()).toContainEqual(
      expect.objectContaining({
        type: "subscribe",
        sessionId: "s2",
        reqId: expect.stringMatching(/^req_\d+$/),
      }),
    );

    // server events reach handlers
    ws1.simulateMessage({ type: "state_changed", sessionId: "s1" });
    expect(events).toHaveLength(1);
    expect(events[0].type).toBe("state_changed");

    // command frames
    transport.prompt("s1", "hello", [
      { data: "abc", mimeType: "image/png", name: "a.png" },
    ]);
    transport.steer("s1", "wait");
    transport.abort("s1");
    transport.compact("s1", "keep decisions");
    transport.setModel("s1", "anthropic", "claude");
    transport.setThinkingLevel("s1", "high");
    transport.respondExtensionUI("s1", {
      id: "ui-1",
      confirmed: true,
    });
    const frames = ws1.sentFrames();
    const withReq = (obj: Record<string, unknown>) =>
      expect.objectContaining({
        ...obj,
        reqId: expect.stringMatching(/^req_\d+$/),
      });
    expect(frames).toContainEqual(
      withReq({
        type: "prompt",
        sessionId: "s1",
        message: "hello",
        images: [{ data: "abc", mimeType: "image/png", name: "a.png" }],
      }),
    );
    expect(frames).toContainEqual(
      withReq({
        type: "steer",
        sessionId: "s1",
        message: "wait",
      }),
    );
    expect(frames).toContainEqual(withReq({ type: "abort", sessionId: "s1" }));
    expect(frames).toContainEqual(
      withReq({
        type: "compact",
        sessionId: "s1",
        customInstructions: "keep decisions",
      }),
    );
    expect(frames).toContainEqual(
      withReq({
        type: "set_model",
        sessionId: "s1",
        provider: "anthropic",
        modelId: "claude",
      }),
    );
    expect(frames).toContainEqual(
      withReq({
        type: "set_thinking_level",
        sessionId: "s1",
        level: "high",
      }),
    );
    expect(frames).toContainEqual(
      withReq({
        type: "extension_ui_response",
        sessionId: "s1",
        id: "ui-1",
        confirmed: true,
      }),
    );

    // keepalive ping is sent periodically
    await waitFor(() =>
      ws1.sentFrames().some((frame) => frame.type === "ping"),
    );

    // connection drops -> reconnecting + automatic re-subscribe on next socket
    ws1.simulateClose();
    await waitFor(() => statuses.includes("reconnecting"));
    await waitFor(() => MockWebSocket.instances.length === 2);
    const ws2 = MockWebSocket.instances[1];
    ws2.simulateOpen();
    await waitFor(() => ws2.sentFrames().length >= 2);
    const resubscribed = ws2.sentFrames();
    expect(resubscribed).toContainEqual(
      withReq({
        type: "subscribe",
        sessionId: "s1",
      }),
    );
    expect(resubscribed).toContainEqual(
      withReq({
        type: "subscribe",
        sessionId: "s2",
      }),
    );

    // unsubscribing removes session from future re-subscriptions
    transport.unsubscribe("s1");
    expect(ws2.sentFrames()).toContainEqual(
      withReq({
        type: "unsubscribe",
        sessionId: "s1",
      }),
    );
    ws2.simulateClose();
    await waitFor(() => MockWebSocket.instances.length === 3);
    const ws3 = MockWebSocket.instances[2];
    ws3.simulateOpen();
    await waitFor(() => ws3.sentFrames().length >= 1);
    expect(ws3.sentFrames()).not.toContainEqual(
      expect.objectContaining({
        type: "subscribe",
        sessionId: "s1",
      }),
    );
    expect(ws3.sentFrames()).toContainEqual(
      withReq({
        type: "subscribe",
        sessionId: "s2",
      }),
    );

    transport.dispose();
    expect(transport.getConnectionStatus()).toBe("disconnected");
  });
});
