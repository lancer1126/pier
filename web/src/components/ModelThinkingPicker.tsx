import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  Info,
  Search,
} from "lucide-react";
import type {
  ActiveSessionState,
  ModelInfo,
  ThinkingLevel,
} from "../types/protocol";
import { THINKING_LEVEL_OPTIONS } from "../lib/constants";
import { modelDisplayName, modelKey } from "../lib/format";
import { useWorkbenchStore } from "../state/workbenchStore";
import { ModelBrandIcon } from "./ModelBrandIcon";

const SUBMENU_WIDTH = 164;
const SUBMENU_GAP = 6;
const MARQUEE_DELAY_MS = 450;

function MarqueeModelName({
  text,
  hovered,
  className = "",
}: {
  text: string;
  hovered: boolean;
  className?: string;
}) {
  const outerRef = useRef<HTMLSpanElement>(null);
  const [scrollDist, setScrollDist] = useState(0);

  useEffect(() => {
    if (!hovered) {
      setScrollDist(0);
      return;
    }
    const timer = window.setTimeout(() => {
      const outer = outerRef.current;
      if (!outer) return;
      const overflow = outer.scrollWidth - outer.clientWidth;
      if (overflow > 1) {
        setScrollDist(Math.ceil(overflow) + 8);
      }
    }, MARQUEE_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      setScrollDist(0);
    };
  }, [hovered, text]);

  const scrolling = scrollDist > 0;
  const durationSec = scrolling ? Math.max(2.6, (scrollDist / 34) * 2.4) : 0;

  return (
    <span
      ref={outerRef}
      className={`block min-w-0 overflow-hidden whitespace-nowrap ${
        scrolling ? "" : "text-ellipsis"
      } ${className}`}
    >
      <span
        style={
          scrolling
            ? ({
                "--marquee-dist": `${scrollDist}px`,
                animation: `pier-marquee ${durationSec.toFixed(2)}s linear infinite`,
              } as CSSProperties)
            : undefined
        }
        className={scrolling ? "inline-block" : "inline"}
      >
        {text}
      </span>
    </span>
  );
}

const PRIMARY_THINKING_ORDER: ThinkingLevel[] = [
  "off",
  "low",
  "medium",
  "high",
  "xhigh",
];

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
  const [hoveredKey, setHoveredKey] = useState<string | null>(null);
  const [hoveredRowKey, setHoveredRowKey] = useState<string | null>(null);
  const [submenuPos, setSubmenuPos] = useState<{
    left: number;
    top: number;
    side: "right" | "left";
  } | null>(null);

  const containerRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const submenuRef = useRef<HTMLDivElement>(null);
  const rowRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const currentModel = state?.model ?? null;
  const currentKey = currentModel ? modelKey(currentModel) : "";

  const models = useMemo(() => {
    const available = state?.availableModels ?? [];
    const list: ModelInfo[] = [...available];
    if (
      currentModel &&
      !list.some((m) => modelKey(m) === modelKey(currentModel))
    ) {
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

  const hoveredModel = useMemo(
    () => filteredModels.find((m) => modelKey(m) === hoveredKey) ?? null,
    [filteredModels, hoveredKey],
  );

  const supportsReasoning = (m: ModelInfo | null) =>
    m !== null && m.reasoning !== false;

  useEffect(() => {
    if (!open) {
      setQuery("");
      setHoveredKey(null);
      setHoveredRowKey(null);
      setSubmenuPos(null);
      return;
    }

    const onDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current?.contains(target) ||
        submenuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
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

  useLayoutEffect(() => {
    if (!open || !hoveredModel || !supportsReasoning(hoveredModel)) {
      setSubmenuPos(null);
      return;
    }
    const panelEl = panelRef.current;
    const rowEl = rowRefs.current[modelKey(hoveredModel)];
    if (!panelEl || !rowEl) return;

    const panelRect = panelEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const estHeight = submenuRef.current?.offsetHeight || 228;

    const fitsRight =
      panelRect.right + SUBMENU_GAP + SUBMENU_WIDTH <= window.innerWidth - 8;
    const side: "right" | "left" = fitsRight ? "right" : "left";
    const left = fitsRight
      ? panelRect.right + SUBMENU_GAP
      : Math.max(8, panelRect.left - SUBMENU_GAP - SUBMENU_WIDTH);

    let top = rowRect.top - 8;
    top = Math.max(8, Math.min(top, window.innerHeight - estHeight - 8));

    setSubmenuPos({ left, top, side });
  }, [open, hoveredModel, filteredModels.length]);

  if (!state) return null;

  const thinking = state.thinkingLevel;
  const thinkingOpt = THINKING_LEVEL_OPTIONS.find((o) => o.value === thinking);
  const thinkingLabel = thinkingOpt?.label ?? thinking;

  const submenuOptions = useMemo(() => {
    const allowed = new Set<ThinkingLevel>(PRIMARY_THINKING_ORDER);
    if (thinking) allowed.add(thinking);
    return THINKING_LEVEL_OPTIONS.filter((o) => allowed.has(o.value));
  }, [thinking]);

  const modelLabel = currentModel
    ? modelDisplayName(currentModel)
    : state.hydrating
      ? "正在连接…"
      : "选择模型";

  const showTriggerThinking =
    supportsReasoning(currentModel) && thinking && thinking !== "off";

  return (
    <div ref={containerRef} className="relative flex items-center">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-label="切换模型与思考深度"
        title="切换模型与思考深度"
        className={`flex h-8 max-w-[280px] items-center gap-1.5 rounded-full px-2.5 text-[12px] text-muted transition-colors duration-150 hover:bg-hover hover:text-ink ${
          open ? "bg-hover text-ink" : ""
        }`}
      >
        <ModelBrandIcon model={currentModel} className="h-3.5 w-3.5 shrink-0" />
        <span className="truncate font-medium text-ink/90">{modelLabel}</span>
        {showTriggerThinking ? (
          <span className="shrink-0 text-[11.5px] text-muted">
            {thinkingLabel}
          </span>
        ) : null}
        <ChevronDown className="h-3.5 w-3.5 shrink-0 text-muted" />
      </button>

      {open ? (
        <>
          {/* Primary Model Card */}
          <div
            ref={panelRef}
            className="absolute bottom-full left-0 z-40 mb-2 w-[288px] overflow-hidden rounded-2xl border border-line bg-canvas p-1.5 shadow-pop"
          >
            <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
              <span className="text-[11px] font-medium text-muted">模型</span>
              {models.length > 0 ? (
                <span className="text-[10.5px] tabular-nums text-faint">
                  {models.length}
                </span>
              ) : null}
            </div>

            {models.length > 6 ? (
              <div className="relative mb-1 px-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3 w-3 -translate-y-1/2 text-faint" />
                <input
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="筛选模型…"
                  className="h-7 w-full rounded-lg border border-line bg-subtle/60 pl-7 pr-2 text-[12px] text-ink outline-none placeholder:text-faint focus:border-line-strong"
                />
              </div>
            ) : null}

            <div
              className="max-h-64 space-y-0.5 overflow-y-auto px-0.5 pb-0.5"
              onScroll={() => {
                // Keep submenu aligned while scrolling
                if (hoveredKey) setHoveredKey((k) => k);
              }}
            >
              {filteredModels.length === 0 ? (
                <div className="px-3 py-5 text-center text-[11.5px] text-faint">
                  {models.length === 0 ? "暂无可用模型" : "没有匹配的模型"}
                </div>
              ) : (
                filteredModels.map((m) => {
                  const key = modelKey(m);
                  const active = key === currentKey;
                  const highlighted = key === hoveredKey;
                  const rowHovered = key === hoveredRowKey;
                  const canThink = supportsReasoning(m);

                  return (
                    <button
                      key={key}
                      ref={(el) => {
                        rowRefs.current[key] = el;
                      }}
                      type="button"
                      onMouseEnter={() => {
                        setHoveredRowKey(key);
                        setHoveredKey(canThink ? key : null);
                      }}
                      onMouseLeave={() => {
                        setHoveredRowKey((cur) => (cur === key ? null : cur));
                      }}
                      onClick={() => {
                        setModel(sessionId, m.provider, m.id);
                        setOpen(false);
                      }}
                      className={`flex h-7 w-full items-center gap-2 rounded-lg px-2.5 text-left transition-colors duration-150 ${
                        highlighted || rowHovered
                          ? "bg-hover text-ink"
                          : active
                            ? "text-ink hover:bg-hover"
                            : "text-muted hover:bg-hover hover:text-ink"
                      }`}
                    >
                      <ModelBrandIcon model={m} className="h-3.5 w-3.5 shrink-0" />
                      <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
                        <MarqueeModelName
                          text={modelDisplayName(m)}
                          hovered={rowHovered}
                          className={`text-[12px] ${
                            active ? "font-medium" : ""
                          }`}
                        />
                        {active && canThink && thinking && thinking !== "off" ? (
                          <span className="shrink-0 text-[11.5px] text-faint">
                            {thinkingLabel}
                          </span>
                        ) : m.provider ? (
                          <span className="shrink-0 max-w-[38%] truncate text-[10.5px] text-faint/80">
                            {m.provider}
                          </span>
                        ) : null}
                      </span>

                      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                        {active ? (
                          <Check className="h-3.5 w-3.5 text-ink" />
                        ) : canThink ? (
                          <ChevronRight className="h-3.5 w-3.5 text-faint" />
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>

          {/* Cascading Thinking Effort Submenu */}
          {hoveredModel && submenuPos ? (
            <div
              ref={submenuRef}
              style={{
                left: submenuPos.left,
                top: submenuPos.top,
                width: SUBMENU_WIDTH,
              }}
              className="fixed z-50"
            >
              {/* Invisible hover bridge so moving diagonally from model row to submenu never drops hover */}
              <div
                aria-hidden="true"
                className={`absolute inset-y-0 w-3 ${
                  submenuPos.side === "right" ? "-left-3" : "-right-3"
                }`}
              />
              <div className="overflow-hidden rounded-2xl border border-line bg-canvas p-1.5 shadow-pop">
                <div className="flex items-center justify-between px-2.5 pb-1 pt-1">
                  <span className="text-[11px] font-medium text-muted">
                    思考深度
                  </span>
                  <span
                    title="思考深度越高，模型推理越充分，响应时间与 Token 消耗也会相应增加"
                    className="flex h-4 w-4 items-center justify-center text-faint"
                  >
                    <Info className="h-3 w-3" />
                  </span>
                </div>
                <div className="space-y-0.5">
                  {submenuOptions.map((opt) => {
                    const isCurrentCombo =
                      modelKey(hoveredModel) === currentKey &&
                      opt.value === thinking;
                    return (
                      <button
                        key={opt.value}
                        type="button"
                        onClick={() => {
                          if (modelKey(hoveredModel) !== currentKey) {
                            setModel(
                              sessionId,
                              hoveredModel.provider,
                              hoveredModel.id,
                            );
                          }
                          setThinkingLevel(sessionId, opt.value);
                          setOpen(false);
                        }}
                        className={`flex h-7 w-full items-center justify-between rounded-lg px-2.5 text-left text-[12px] transition-colors duration-150 ${
                          isCurrentCombo
                            ? "font-medium text-ink hover:bg-hover"
                            : "text-ink/85 hover:bg-hover hover:text-ink"
                        }`}
                      >
                        <span>{opt.label}</span>
                        {isCurrentCombo ? (
                          <Check className="h-3.5 w-3.5 shrink-0 text-ink" />
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
