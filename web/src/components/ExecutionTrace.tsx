import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  FileCode,
  FilePlus,
  FileText,
  GitBranch,
  Hammer,
  Loader2,
  MessageSquareText,
  Play,
  Search,
  Sparkles,
  Terminal,
  Wrench,
} from "lucide-react";
import type { ExecutionTrace as ExecutionTraceModel, TraceStep } from "../state/renderItems";
import type { ToolCallView } from "../state/streamState";
import { computeEditDiff } from "../lib/diff";
import { formatDurationZh } from "../lib/format";
import { classifyBashCommand, summarizeToolArgs } from "../lib/toolFormat";
import { DiffView } from "./DiffView";

function getStringArg(args: unknown, keys: string[]): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const obj = args as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value.trim();
  }
  return undefined;
}

function getReadRange(args: unknown): string {
  if (!args || typeof args !== "object") return "";
  const obj = args as Record<string, unknown>;
  const start =
    typeof obj.startLine === "number"
      ? obj.startLine
      : typeof obj.start_line === "number"
        ? obj.start_line
        : typeof obj.offset === "number"
          ? obj.offset
          : undefined;
  const end =
    typeof obj.endLine === "number"
      ? obj.endLine
      : typeof obj.end_line === "number"
        ? obj.end_line
        : typeof obj.limit === "number" && typeof start === "number"
          ? start + obj.limit - 1
          : undefined;
  if (start !== undefined && end !== undefined) return `L${start}–${end}`;
  if (start !== undefined) return `L${start}+`;
  return "";
}

function firstLine(text: string | undefined): string {
  if (!text) return "";
  const normalized = text.replace(/\s+/g, " ").trim();
  return normalized;
}

function pretty(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

interface ToolPresentation {
  actionLabel: string;
  runningLabel: string;
  donePhrase: string;
  icon: ReactNode;
  summary: string;
}

function presentTool(tool: ToolCallView): ToolPresentation {
  const name = (tool.toolName || "tool").toLowerCase();
  const path = getStringArg(tool.args, ["path", "file_path", "filePath"]);
  const command = getStringArg(tool.args, ["command", "cmd"]);
  const pattern = getStringArg(tool.args, ["pattern", "query", "q", "glob"]);
  const fallback = summarizeToolArgs(tool.toolName, tool.args);

  if (name === "read") {
    const range = getReadRange(tool.args);
    const target = path || fallback;
    return {
      actionLabel: "读取",
      runningLabel: "正在读取文件",
      donePhrase: "已读取文件",
      icon: <FileText className="h-3.5 w-3.5" />,
      summary: range ? `${target} (${range})` : target,
    };
  }
  if (name === "edit") {
    return {
      actionLabel: "编辑",
      runningLabel: "正在编辑文件",
      donePhrase: "已编辑文件",
      icon: <FileCode className="h-3.5 w-3.5" />,
      summary: path || fallback,
    };
  }
  if (name === "write") {
    return {
      actionLabel: "写入",
      runningLabel: "正在写入文件",
      donePhrase: "已写入文件",
      icon: <FilePlus className="h-3.5 w-3.5" />,
      summary: path || fallback,
    };
  }
  if (name === "bash" || name === "shell" || name === "exec") {
    const summary = command || fallback;
    const category = classifyBashCommand(command);
    switch (category) {
      case "read":
        return {
          actionLabel: "读取",
          runningLabel: "正在读取文件",
          donePhrase: "已读取文件",
          icon: <FileText className="h-3.5 w-3.5" />,
          summary,
        };
      case "edit":
        return {
          actionLabel: "编辑",
          runningLabel: "正在编辑文件",
          donePhrase: "已编辑文件",
          icon: <FileCode className="h-3.5 w-3.5" />,
          summary,
        };
      case "search":
        return {
          actionLabel: "搜索内容",
          runningLabel: "正在搜索代码",
          donePhrase: "已搜索代码",
          icon: <Search className="h-3.5 w-3.5" />,
          summary,
        };
      case "find":
        return {
          actionLabel: "查找文件",
          runningLabel: "正在查找文件",
          donePhrase: "已查找文件",
          icon: <Search className="h-3.5 w-3.5" />,
          summary,
        };
      case "test":
        return {
          actionLabel: "运行测试",
          runningLabel: "正在运行测试",
          donePhrase: "运行了测试",
          icon: <Play className="h-3.5 w-3.5" />,
          summary,
        };
      case "build":
        return {
          actionLabel: "构建检查",
          runningLabel: "正在构建检查",
          donePhrase: "执行了构建检查",
          icon: <Hammer className="h-3.5 w-3.5" />,
          summary,
        };
      case "git":
        return {
          actionLabel: "Git 操作",
          runningLabel: "正在执行 Git 操作",
          donePhrase: "执行了 Git 操作",
          icon: <GitBranch className="h-3.5 w-3.5" />,
          summary,
        };
      default:
        return {
          actionLabel: "运行命令",
          runningLabel: "正在运行命令",
          donePhrase: "执行了命令",
          icon: <Terminal className="h-3.5 w-3.5" />,
          summary,
        };
    }
  }
  if (name === "grep" || name === "rg" || name === "search") {
    return {
      actionLabel: "搜索内容",
      runningLabel: "正在搜索代码",
      donePhrase: "已搜索代码",
      icon: <Search className="h-3.5 w-3.5" />,
      summary: pattern || path || fallback,
    };
  }
  if (name === "find" || name === "glob" || name === "ls" || name === "list") {
    return {
      actionLabel: "查找文件",
      runningLabel: "正在查找文件",
      donePhrase: "已查找文件",
      icon: <Search className="h-3.5 w-3.5" />,
      summary: pattern || path || fallback,
    };
  }
  return {
    actionLabel: tool.toolName || "工具",
    runningLabel: `正在执行 ${tool.toolName || "工具"}`,
    donePhrase: `调用了 ${tool.toolName || "工具"}`,
    icon: <Wrench className="h-3.5 w-3.5" />,
    summary: fallback,
  };
}

function buildRunningHeader(steps: TraceStep[]): string {
  // Prefer the latest actively running step, otherwise the last step in the trace.
  const active =
    [...steps]
      .reverse()
      .find(
        (s) =>
          (s.kind === "tool" && s.tool.status === "running") ||
          (s.kind === "thinking" && s.streaming),
      ) ?? steps[steps.length - 1];

  if (!active) return "正在处理…";
  if (active.kind === "thinking") return "正在思考…";
  if (active.kind === "note") return "正在整理思路…";

  const info = presentTool(active.tool);
  return info.summary ? `${info.runningLabel} · ${info.summary}` : `${info.runningLabel}…`;
}

function buildDoneSummary(steps: TraceStep[]): string {
  const phrases: string[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    if (step.kind !== "tool") continue;
    const phrase = presentTool(step.tool).donePhrase;
    if (!seen.has(phrase)) {
      seen.add(phrase);
      phrases.push(phrase);
    }
  }
  if (phrases.length > 0) {
    return phrases.slice(0, 4).join("，");
  }
  return "已完成思考";
}

function ToolDetailBody({ tool }: { tool: ToolCallView }) {
  const name = (tool.toolName || "tool").toLowerCase();
  const running = tool.status === "running";
  const outputText = running
    ? tool.partialText || tool.outputText
    : tool.outputText;
  const editDiff = useMemo(
    () =>
      name === "edit"
        ? computeEditDiff(tool.args, tool.result ?? tool.outputText)
        : null,
    [name, tool.args, tool.result, tool.outputText],
  );
  const command = getStringArg(tool.args, ["command", "cmd"]);

  return (
    <div className="ml-5 mt-1 mb-1.5 overflow-hidden rounded-lg border border-line/60 bg-subtle/50">
      {name === "read" ? (
        <pre className="max-h-[360px] overflow-auto px-3 py-2.5 font-mono text-[11.5px] leading-5 text-ink/90">
          {outputText || (running ? "读取中…" : "（无内容）")}
        </pre>
      ) : name === "edit" ? (
        <div className="bg-canvas/70">
          {editDiff && editDiff.lines.length > 0 ? (
            <DiffView diff={editDiff} />
          ) : outputText ? (
            <pre className="max-h-[320px] overflow-auto px-3 py-2.5 font-mono text-[11.5px] leading-5 text-ink/90">
              {outputText}
            </pre>
          ) : (
            <pre className="max-h-[240px] overflow-auto px-3 py-2.5 font-mono text-[11px] leading-5 text-muted">
              {pretty(tool.args) || "（无参数）"}
            </pre>
          )}
        </div>
      ) : name === "bash" || name === "shell" || name === "exec" ? (
        <div>
          {command ? (
            <div className="border-b border-line/60 px-3 py-1.5 font-mono text-[11px] text-muted">
              $ {command}
            </div>
          ) : null}
          <pre className="max-h-[360px] overflow-auto px-3 py-2.5 font-mono text-[11.5px] leading-5 text-ink/90">
            {outputText || (running ? "运行中…" : "（无输出）")}
          </pre>
        </div>
      ) : (
        <div className="divide-y divide-line/60">
          {tool.args !== undefined ? (
            <div className="px-3 py-2">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-faint">
                参数
              </div>
              <pre className="max-h-48 overflow-auto font-mono text-[11px] text-muted">
                {pretty(tool.args)}
              </pre>
            </div>
          ) : null}
          {outputText ? (
            <div className="px-3 py-2">
              <div className="mb-1 text-[10px] uppercase tracking-wider text-faint">
                输出
              </div>
              <pre className="max-h-64 overflow-auto font-mono text-[11.5px] text-ink/90">
                {outputText}
              </pre>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

function TraceStepRow({ step }: { step: TraceStep }) {
  const [open, setOpen] = useState(false);

  if (step.kind === "thinking") {
    const preview = firstLine(step.thinking) || (step.streaming ? "思考中…" : "（空）");
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="group/step flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] leading-5 transition-colors duration-150 hover:bg-hover/80"
        >
          <Sparkles
            className={`h-3.5 w-3.5 shrink-0 ${
              step.streaming ? "animate-pulse text-accent" : "text-faint"
            }`}
          />
          <span className="shrink-0 text-muted">思考</span>
          <span className="shrink-0 text-faint">·</span>
          <span
            className={`min-w-0 flex-1 truncate ${
              step.streaming
                ? "text-ink/85"
                : "text-faint transition-colors group-hover/step:text-muted"
            }`}
          >
            {preview}
          </span>
        </button>
        {open ? (
          <div className="ml-5 mt-1 mb-1.5 max-h-72 overflow-y-auto border-l-2 border-line/70 py-1 pl-3 pr-2 font-mono text-[12px] leading-6 text-muted">
            <div className="whitespace-pre-wrap break-words">
              {step.thinking || "（空）"}
            </div>
          </div>
        ) : null}
      </div>
    );
  }

  if (step.kind === "note") {
    const preview = firstLine(step.text);
    return (
      <div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          className="group/step flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] leading-5 transition-colors duration-150 hover:bg-hover/80"
        >
          <MessageSquareText className="h-3.5 w-3.5 shrink-0 text-faint" />
          <span className="shrink-0 text-muted">说明</span>
          <span className="shrink-0 text-faint">·</span>
          <span className="min-w-0 flex-1 truncate text-faint transition-colors group-hover/step:text-muted">
            {preview}
          </span>
        </button>
        {open ? (
          <div className="ml-5 mt-1 mb-1.5 max-h-60 overflow-y-auto border-l-2 border-line/70 py-1 pl-3 pr-2 text-[12.5px] leading-6 text-muted">
            <div className="whitespace-pre-wrap break-words">{step.text}</div>
          </div>
        ) : null}
      </div>
    );
  }

  // tool step
  const { tool } = step;
  const info = presentTool(tool);
  const running = tool.status === "running";
  const error = tool.isError || tool.status === "error";
  const errorLine = error ? firstLine(tool.outputText) : "";
  const displaySummary = error && errorLine ? errorLine : info.summary;

  return (
    <div>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="group/step flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-[12.5px] leading-5 transition-colors duration-150 hover:bg-hover/80"
      >
        <span
          className={`shrink-0 ${
            error
              ? "text-danger/80"
              : running
                ? "text-ink/80"
                : "text-faint"
          }`}
        >
          {info.icon}
        </span>
        <span
          className={`shrink-0 ${
            running ? "text-ink/85" : "text-muted"
          }`}
        >
          {info.actionLabel}
        </span>
        {displaySummary ? (
          <>
            <span className="shrink-0 text-faint">·</span>
            <span
              className={`min-w-0 flex-1 truncate font-mono text-[12px] ${
                error
                  ? "text-danger/90"
                  : running
                    ? "text-ink/85"
                    : "text-faint transition-colors group-hover/step:text-muted"
              }`}
            >
              {displaySummary}
            </span>
          </>
        ) : null}
      </button>
      {open ? <ToolDetailBody tool={tool} /> : null}
    </div>
  );
}

export function ExecutionTrace({ trace }: { trace: ExecutionTraceModel }) {
  // Running: expanded by default (Figure 1). Completed: collapsed by default (Figure 2).
  const [expanded, setExpanded] = useState(trace.running);
  const [innerExpanded, setInnerExpanded] = useState(true);
  const prevRunningRef = useRef(trace.running);

  // Live timer for actively running traces.
  const liveStartRef = useRef<number | null>(
    trace.running ? (trace.startedAtMs ?? Date.now()) : null,
  );
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [lockedDurationMs, setLockedDurationMs] = useState<number | null>(null);

  useEffect(() => {
    const wasRunning = prevRunningRef.current;
    prevRunningRef.current = trace.running;

    if (!wasRunning && trace.running) {
      liveStartRef.current = trace.startedAtMs ?? Date.now();
      setLockedDurationMs(null);
      setExpanded(true);
      setInnerExpanded(true);
    } else if (wasRunning && !trace.running) {
      if (liveStartRef.current !== null) {
        setLockedDurationMs(Math.max(1000, Date.now() - liveStartRef.current));
      }
      // Auto-collapse when execution finishes so the final reply stands out cleanly.
      setExpanded(false);
    }
  }, [trace.running, trace.startedAtMs]);

  useEffect(() => {
    if (!trace.running) return;
    if (liveStartRef.current === null) {
      liveStartRef.current = trace.startedAtMs ?? Date.now();
    }
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [trace.running, trace.startedAtMs]);

  const durationText = useMemo(() => {
    if (trace.running) {
      const start = liveStartRef.current ?? trace.startedAtMs ?? nowMs;
      return formatDurationZh(Math.max(1000, nowMs - start));
    }
    if (lockedDurationMs !== null) {
      return formatDurationZh(lockedDurationMs);
    }
    if (
      trace.startedAtMs !== undefined &&
      trace.endedAtMs !== undefined &&
      trace.endedAtMs > trace.startedAtMs &&
      trace.endedAtMs - trace.startedAtMs < 24 * 60 * 60 * 1000
    ) {
      return formatDurationZh(trace.endedAtMs - trace.startedAtMs);
    }
    return "";
  }, [
    trace.running,
    trace.startedAtMs,
    trace.endedAtMs,
    nowMs,
    lockedDurationMs,
  ]);

  const runningHeader = useMemo(
    () => (trace.running ? buildRunningHeader(trace.steps) : ""),
    [trace.running, trace.steps],
  );
  const doneSummary = useMemo(
    () => buildDoneSummary(trace.steps),
    [trace.steps],
  );

  // Figure 1: Running state
  if (trace.running) {
    return (
      <div className="my-1">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          className="flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-[13px] text-muted transition-colors duration-150 hover:bg-hover/70 hover:text-ink"
        >
          {expanded ? (
            <ChevronUp className="h-3.5 w-3.5 shrink-0 text-faint" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-faint" />
          )}
          <span className="min-w-0 flex-1 truncate">{runningHeader}</span>
        </button>

        {expanded ? (
          <div className="mt-1 max-h-[340px] space-y-0.5 overflow-y-auto pl-1 pr-1">
            {trace.steps.map((step) => (
              <TraceStepRow key={step.id} step={step} />
            ))}
          </div>
        ) : null}

        <div className="mt-2.5 flex items-center gap-1.5 border-t border-line/60 pt-2.5 text-[12.5px] text-blue-600/85 dark:text-blue-400/85">
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin" />
          <span>
            思考与执行中{durationText ? `，用时 ${durationText}` : ""}…
          </span>
        </div>
      </div>
    );
  }

  // Figure 2: Completed state
  return (
    <div className="my-1">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="inline-flex items-center gap-1.5 rounded-md px-1 py-1 text-[13px] text-muted transition-colors duration-150 hover:bg-hover/70 hover:text-ink"
      >
        <span>
          已完成{durationText ? `，用时 ${durationText}` : ""}
        </span>
        {expanded ? (
          <ChevronUp className="h-3.5 w-3.5 text-faint" />
        ) : (
          <ChevronDown className="h-3.5 w-3.5 text-faint" />
        )}
      </button>

      {expanded ? (
        <div className="mt-1.5 border-t border-line/60 pt-2">
          <button
            type="button"
            onClick={() => setInnerExpanded((v) => !v)}
            className="flex w-full items-center gap-1.5 rounded-md px-1 py-1 text-left text-[12.5px] text-muted transition-colors duration-150 hover:bg-hover/70 hover:text-ink"
          >
            {innerExpanded ? (
              <ChevronUp className="h-3.5 w-3.5 shrink-0 text-faint" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5 shrink-0 text-faint" />
            )}
            <span className="truncate">{doneSummary}</span>
          </button>

          {innerExpanded ? (
            <div className="mt-1 max-h-[360px] space-y-0.5 overflow-y-auto pl-1 pr-1">
              {trace.steps.map((step) => (
                <TraceStepRow key={step.id} step={step} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
