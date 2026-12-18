import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Search, Sparkles } from "lucide-react";
import type { ActiveSessionState, ModelInfo, ThinkingLevel } from "../types/protocol";
import { THINKING_LEVEL_OPTIONS } from "../lib/constants";
import { modelDisplayName, modelKey } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";

export function ModelThinkingPicker({
  sessionId,
  state,
}: {
  sessionId: string;
  state: ActiveSessionState | null;
}) {
  const setModel = useWorkbenchStore((s) => s.setModel);
  const setThinkingLevel = useWorkbenchStore((s) => s.setThinkingLevel);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [showAllThinking, setShowAllThinking] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) {
      setQuery("");
      return;
    }
    const onDown = (event: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(event.target as Node)
      ) {
        setOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const currentModel = state?.model ?? null;
  const currentKey = currentModel ? modelKey(currentModel) : "";

  const models = useMemo(() => {
    const available = state?.availableModels ?? [];
    const list: ModelInfo[] = [...available];
    if (currentModel && !list.some((m) => modelKey(m) === modelKey(currentModel))) {
      list.unshift(currentModel);
    }
    return list;
  }, [state?.availableModels, currentModel]);

  const filteredModels = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return models;
    return models.filter((m) => {
      const hay = `${m.name ?? ""} ${m.id} ${m.provider}`.toLowerCase();
      return hay.includes(q);
    });
  }, [models, query]);

  if (!state) return null;

  const thinking = state.thinkingLevel;
  const thinkingOpt = THINKING_LEVEL_OPTIONS.find((o) => o.value === thinking);
  const thinkingLabel = thinkingOpt?.label ?? thinking;
  const isCustomThinking = thinkingOpt ? !thinkingOpt.common : true;

  const visibleThinking =
    showAllThinking || isCustomThinking
      ? THINKING_LEVEL_OPTIONS
      : THINKING_LEVEL_OPTIONS.filter((o) => o.common);

  const modelLabel = currentModel
    ? modelDisplayName(currentModel)
    : state.hydrating
      ? "正在连接…"
      : "选择模型";

  return (
    <div ref={containerRef} className="relative flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="切换模型与思考等级"
        title="切换模型与思考等级"
        className={`flex h-8 max-w-[270px] items-center gap-1.5 rounded-full px-3 text-[12.5px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink ${
          open ? "bg-hover text-ink" : ""
        }`}
      >
        <Sparkles className="h-3.5 w-3.5 shrink-0 text-muted" />
        <span className="truncate font-medium text-ink/90">{modelLabel}</span>
        {thinking && thinking !== "off" ? (
          <span className="shrink-0 text-[12px] text-muted">
            {thinkingLabel}
          </span>
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
      </button>

      {open ? (
        <div className="absolute bottom-full left-0 z-40 mb-2 w-[292px] overflow-hidden rounded-xl border border-line bg-canvas p-2 shadow-pop">
          {/* Thinking level */}
          <div className="flex items-center justify-between px-1.5 pb-1.5 pt-0.5">
            <span className="text-[10.5px] font-medium text-faint">
              思考等级
            </span>
            {!showAllThinking && !isCustomThinking ? (
              <button
                type="button"
                onClick={() => setShowAllThinking(true)}
                className="rounded-full px-2 py-0.5 text-[10.5px] text-faint transition-colors duration-150 hover:bg-hover hover:text-ink"
              >
                更多
              </button>
            ) : null}
          </div>
          <div className="flex flex-wrap gap-1 px-0.5">
            {visibleThinking.map((opt) => {
              const active = opt.value === thinking;
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() =>
                    setThinkingLevel(sessionId, opt.value as ThinkingLevel)
                  }
                  className={`rounded-full px-2.5 py-1 text-[11.5px] transition-colors duration-150 ${
                    active
                      ? "bg-active font-medium text-ink"
                      : "text-muted hover:bg-hover hover:text-ink"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="my-2 h-px bg-line" />

          {/* Model list */}
          <div className="px-1.5 pb-1 text-[10.5px] font-medium text-faint">
            模型
          </div>
          {models.length > 6 ? (
            <div className="relative mb-1.5 px-0.5">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3 w-3 -translate-y-1/2 text-faint" />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="筛选模型…"
                className="h-7 w-full rounded-md border border-line bg-subtle/70 pl-7 pr-2 text-xs text-ink outline-none placeholder:text-faint focus:border-line-strong"
              />
            </div>
          ) : null}

          <div className="max-h-56 overflow-y-auto">
            {filteredModels.length === 0 ? (
              <div className="px-2 py-4 text-center text-[11.5px] text-faint">
                {models.length === 0 ? "暂无可用模型" : "没有匹配的模型"}
              </div>
            ) : (
              filteredModels.map((m) => {
                const key = modelKey(m);
                const active = key === currentKey;
                return (
                  <button
                    key={key}
                    type="button"
                    onClick={() => {
                      setModel(sessionId, m.provider, m.id);
                      setOpen(false);
                    }}
                    className={`flex w-full items-center gap-2 rounded-[10px] px-2.5 py-1.5 text-left transition-colors duration-150 ${
                      active
                        ? "bg-active text-ink"
                        : "text-ink/85 hover:bg-hover hover:text-ink"
                    }`}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[12px] font-medium">
                        {modelDisplayName(m)}
                      </span>
                      {m.provider ? (
                        <span className="block truncate font-mono text-[10px] text-faint">
                          {m.provider}
                        </span>
                      ) : null}
                    </span>
                    {active ? (
                      <Check className="h-3.5 w-3.5 shrink-0 text-ink" />
                    ) : null}
                  </button>
                );
              })
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
