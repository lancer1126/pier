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
    <main className="flex min-h-0 flex-1 flex-col bg-canvas">
      <ChatView sessionId={tab.sessionId} />
      <div className="shrink-0 bg-canvas px-4 pb-4 pt-1 sm:px-6">
        <div className="mx-auto w-full max-w-[860px]">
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
