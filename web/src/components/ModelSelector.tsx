import { useMemo } from "react";
import { Cpu } from "lucide-react";
import type { ActiveSessionState, ModelInfo } from "../types/protocol";
import { modelKey } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";

export function ModelSelector({
  sessionId,
  state,
}: {
  sessionId: string;
  state: ActiveSessionState | null;
}) {
  const setModel = useWorkbenchStore((s) => s.setModel);
  const current = state?.model ?? null;
  const currentKey = current ? modelKey(current) : "";

  const options = useMemo(() => {
    const available = state?.availableModels ?? [];
    const list: ModelInfo[] = [...available];
    if (current && !list.some((m) => modelKey(m) === modelKey(current))) {
      list.unshift(current);
    }
    return list;
  }, [state?.availableModels, current]);

  if (!state) return null;

  return (
    <div className="flex items-center gap-1" title="切换模型">
      <Cpu className="h-3.5 w-3.5 shrink-0 text-faint" />
      <select
        aria-label="模型选择"
        value={currentKey}
        disabled={options.length === 0}
        onChange={(e) => {
          const selected = options.find((m) => modelKey(m) === e.target.value);
          if (selected) {
            setModel(sessionId, selected.provider, selected.id);
          }
        }}
        className="h-7 max-w-[190px] cursor-pointer truncate rounded-md border border-line bg-panel px-1.5 text-[11px] text-muted outline-none transition hover:text-ink focus:border-accent/60 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {options.length === 0 ? (
          <option value="">未选择模型</option>
        ) : null}
        {options.map((m) => (
          <option key={modelKey(m)} value={modelKey(m)}>
            {m.name || m.id}
            {m.provider ? ` · ${m.provider}` : ""}
          </option>
        ))}
        {currentKey && options.length === 0 ? (
          <option value={currentKey}>{currentKey}</option>
        ) : null}
      </select>
    </div>
  );
}
