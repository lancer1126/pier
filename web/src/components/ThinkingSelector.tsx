import { Brain } from "lucide-react";
import type { ActiveSessionState, ThinkingLevel } from "../types/protocol";
import { THINKING_LEVEL_OPTIONS } from "../lib/constants";
import { useWorkbenchStore } from "../state/workbenchStore";

export function ThinkingSelector({
  sessionId,
  state,
}: {
  sessionId: string;
  state: ActiveSessionState | null;
}) {
  const setThinkingLevel = useWorkbenchStore((s) => s.setThinkingLevel);
  if (!state) return null;
  const current = state.thinkingLevel;
  const known = THINKING_LEVEL_OPTIONS.some((o) => o.value === current);
  const currentLabel =
    THINKING_LEVEL_OPTIONS.find((o) => o.value === current)?.label ?? current;

  return (
    <div className="flex items-center gap-1" title="思考等级">
      <Brain className="h-3.5 w-3.5 shrink-0 text-faint" />
      <select
        aria-label="思考等级"
        value={current}
        onChange={(e) =>
          setThinkingLevel(sessionId, e.target.value as ThinkingLevel)
        }
        className="h-7 cursor-pointer rounded-md border border-line bg-panel px-1.5 text-[11px] text-muted outline-none transition hover:text-ink focus:border-accent/60"
      >
        {!known ? <option value={current}>{currentLabel}</option> : null}
        {THINKING_LEVEL_OPTIONS.map((opt) => (
          <option key={opt.value} value={opt.value}>
            {opt.label}
          </option>
        ))}
      </select>
    </div>
  );
}
