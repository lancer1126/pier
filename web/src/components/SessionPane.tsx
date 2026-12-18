import type { TabInfo } from "../state/workbenchStore";
import { useWorkbenchStore } from "../state/workbenchStore";
import { ChatView } from "./ChatView";
import { Composer } from "./Composer";
import { ExtensionUIPanel } from "./ExtensionUIPanel";

export function SessionPane({ tab }: { tab: TabInfo }) {
  const view = useWorkbenchStore((s) => s.sessions[tab.sessionId]);
  const pendingRequest =
    view?.pendingExtensionUI ??
    (view?.state?.pendingExtensionUI &&
    view.state.pendingExtensionUI.method !== "notify"
      ? view.state.pendingExtensionUI
      : null);

  return (
    <main className="flex min-h-0 flex-1 flex-col">
      <ChatView sessionId={tab.sessionId} />
      <div className="shrink-0 border-t border-line bg-canvas/95">
        <div className="mx-auto w-full max-w-[820px] px-4 py-3 sm:px-6">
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
