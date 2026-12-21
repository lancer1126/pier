import { useEffect, useRef, useState } from "react";
import type { TabInfo } from "../state/workbenchStore";
import { useWorkbenchStore } from "../state/workbenchStore";
import { ChatView } from "./ChatView";
import { Composer } from "./Composer";
import { ExtensionUIPanel } from "./ExtensionUIPanel";

const DEFAULT_BOTTOM_INSET = 136;

export function SessionPane({ tab }: { tab: TabInfo }) {
  const view = useWorkbenchStore((s) => s.sessions[tab.sessionId]);
  const pendingRequest =
    view?.pendingExtensionUI ??
    (view?.state?.pendingExtensionUI &&
    view.state.pendingExtensionUI.method !== "notify"
      ? view.state.pendingExtensionUI
      : null);

  const dockRef = useRef<HTMLDivElement>(null);
  const [bottomInset, setBottomInset] = useState(DEFAULT_BOTTOM_INSET);

  useEffect(() => {
    const el = dockRef.current;
    if (!el) return;
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      if (h > 0) setBottomInset(h);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [pendingRequest]);

  return (
    <main className="relative flex min-h-0 flex-1 flex-col bg-canvas">
      <ChatView sessionId={tab.sessionId} bottomInset={bottomInset} />
      <div
        ref={dockRef}
        className="pointer-events-none absolute bottom-0 left-2 right-2 z-20 px-2 pb-4 pt-6 sm:px-4"
        style={{
          background:
            "linear-gradient(to top, rgb(var(--pier-canvas)) 72%, rgb(var(--pier-canvas) / 0.88) 88%, rgb(var(--pier-canvas) / 0))",
        }}
      >
        <div className="pointer-events-auto mx-auto w-full max-w-[860px]">
          {pendingRequest ? (
            <ExtensionUIPanel
              sessionId={tab.sessionId}
              request={pendingRequest}
            />
          ) : null}
          <Composer sessionId={tab.sessionId} />
        </div>
      </div>
    </main>
  );
}
