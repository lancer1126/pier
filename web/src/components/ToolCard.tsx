import { useMemo, useState, type ReactNode } from "react";
import {
  ChevronRight,
  FileCode,
  FileText,
  Terminal,
  Wrench,
  Loader2,
  AlertTriangle,
} from "lucide-react";
import type { ToolCallView } from "../state/streamState";
import { computeEditDiff } from "../lib/diff";
import {
  extractToolExitCode,
  summarizeToolArgs,
} from "../lib/toolFormat";
import { DiffView } from "./DiffView";

function getStringArg(args: unknown, keys: string[]): string | undefined {
  if (!args || typeof args !== "object") return undefined;
  const obj = args as Record<string, unknown>;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value;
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

function pretty(value: unknown): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function ToolIcon({ name }: { name: string }) {
  if (name === "read") return <FileText className="h-3.5 w-3.5" />;
  if (name === "edit") return <FileCode className="h-3.5 w-3.5" />;
  if (name === "bash") return <Terminal className="h-3.5 w-3.5" />;
  return <Wrench className="h-3.5 w-3.5" />;
}

export function ToolCard({ tool }: { tool: ToolCallView }) {
  const name = (tool.toolName || "tool").toLowerCase();
  const [open, setOpen] = useState(
    name === "edit" || name === "bash",
  );

  const editDiff = useMemo(
    () =>
      name === "edit"
        ? computeEditDiff(tool.args, tool.result ?? tool.outputText)
        : null,
    [name, tool.args, tool.result, tool.outputText],
  );

  const path =
    getStringArg(tool.args, ["path", "file_path", "filePath"]) ||
    summarizeToolArgs(tool.toolName, tool.args);
  const command = getStringArg(tool.args, ["command", "cmd"]);
  const readRange = getReadRange(tool.args);
  const exitCode = useMemo(() => {
    if (name !== "bash") return undefined;
    const fromResult = extractToolExitCode(tool.result);
    if (fromResult !== undefined) return fromResult;
    return extractToolExitCode(tool.outputText);
  }, [name, tool.result, tool.outputText]);

  const running = tool.status === "running";
  const error = tool.isError || tool.status === "error";
  const outputText =
    tool.status === "running"
      ? tool.partialText || tool.outputText
      : tool.outputText;

  let title: ReactNode;
  if (name === "read") {
    title = (
      <span className="block truncate font-mono text-[12px] text-ink/85">
        {path}
        {readRange ? (
          <span className="ml-2 text-[11px] text-faint">{readRange}</span>
        ) : null}
      </span>
    );
  } else if (name === "edit") {
    title = (
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-mono text-[12px] text-ink/85">
          {path}
        </span>
        {editDiff ? (
          <span className="shrink-0 font-mono text-[11px]">
            <span className="text-emerald-600 dark:text-emerald-400">
              +{editDiff.additions}
            </span>{" "}
            <span className="text-red-600 dark:text-red-400">
              -{editDiff.deletions}
            </span>
          </span>
        ) : null}
      </span>
    );
  } else if (name === "bash") {
    title = (
      <span className="block truncate font-mono text-[12px] text-ink/85">
        <span className="mr-1.5 text-faint">$</span>
        {command || path || summarizeToolArgs(tool.toolName, tool.args)}
      </span>
    );
  } else {
    const summary = summarizeToolArgs(tool.toolName, tool.args);
    title = (
      <span className="flex min-w-0 items-center gap-2">
        <span className="shrink-0 font-mono text-[12px] font-medium text-ink/85">
          {tool.toolName || "tool"}
        </span>
        {summary ? (
          <span className="truncate font-mono text-[11px] text-muted">
            {summary}
          </span>
        ) : null}
      </span>
    );
  }

  return (
    <div
      className={`my-2 overflow-hidden rounded-xl border bg-subtle/60 ${
        error ? "border-danger/45" : "border-line"
      }`}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-muted transition-colors duration-150 hover:bg-hover hover:text-ink"
      >
        <ChevronRight
          className={`h-3.5 w-3.5 shrink-0 text-faint transition-transform ${
            open ? "rotate-90" : ""
          }`}
        />
        <span
          className={`shrink-0 ${
            error ? "text-danger" : "text-muted"
          }`}
        >
          <ToolIcon name={name} />
        </span>
        <span className="min-w-0 flex-1 overflow-hidden">{title}</span>

        {name === "bash" ? (
          running ? (
            <span className="flex shrink-0 items-center gap-1.5 text-[11px] text-warning">
              <span className="h-1.5 w-1.5 animate-breathe rounded-full bg-warning" />
              running
            </span>
          ) : error ? (
            <span className="flex shrink-0 items-center gap-1 rounded-md border border-danger/35 bg-danger/10 px-1.5 py-0.5 font-mono text-[10px] text-danger">
              <AlertTriangle className="h-3 w-3" />
              {exitCode !== undefined && exitCode !== null
                ? `exit ${exitCode}`
                : "error"}
            </span>
          ) : (
            <span
              className={`shrink-0 rounded-md border px-1.5 py-0.5 font-mono text-[10px] ${
                exitCode === 0 || exitCode === undefined
                  ? "border-success/35 bg-success/10 text-success"
                  : "border-danger/35 bg-danger/10 text-danger"
              }`}
            >
              {exitCode !== undefined && exitCode !== null
                ? `exit ${exitCode}`
                : "done"}
            </span>
          )
        ) : running ? (
          <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-warning" />
        ) : error ? (
          <span className="shrink-0 rounded-md border border-danger/35 bg-danger/10 px-1.5 py-0.5 text-[10px] text-danger">
            错误
          </span>
        ) : null}
      </button>

      {open ? (
        <div className="border-t border-line/80 bg-subtle">
          {name === "read" ? (
            <pre className="max-h-[420px] overflow-auto px-3.5 py-3 font-mono text-[12px] leading-5 text-ink/90">
              {outputText || (running ? "读取中…" : "（无内容）")}
            </pre>
          ) : name === "edit" ? (
            <div className="bg-canvas/70">
              {editDiff && editDiff.lines.length > 0 ? (
                <DiffView diff={editDiff} />
              ) : outputText ? (
                <pre className="max-h-[360px] overflow-auto px-3.5 py-3 font-mono text-[12px] leading-5 text-ink/90">
                  {outputText}
                </pre>
              ) : (
                <pre className="max-h-[260px] overflow-auto px-3.5 py-3 font-mono text-[11px] leading-5 text-muted">
                  {pretty(tool.args) || "（无参数）"}
                </pre>
              )}
            </div>
          ) : name === "bash" ? (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words px-3.5 py-3 font-mono text-[12px] leading-5 text-ink/90">
              {outputText ||
                (running ? (
                  <span className="text-faint">等待输出…</span>
                ) : (
                  <span className="text-faint">（无输出）</span>
                ))}
            </pre>
          ) : (
            <div className="space-y-2 p-3">
              <div>
                <div className="mb-1 text-[10px] uppercase tracking-wider text-faint">
                  参数
                </div>
                <pre className="max-h-48 overflow-auto rounded-lg border border-line/80 bg-canvas/70 p-2.5 font-mono text-[11px] leading-5 text-ink/85">
                  {pretty(tool.args) || "（无参数）"}
                </pre>
              </div>
              <div>
                <div className="mb-1 text-[10px] uppercase tracking-wider text-faint">
                  结果
                </div>
                <pre
                  className={`max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-lg border p-2.5 font-mono text-[11px] leading-5 ${
                    error
                      ? "border-danger/40 bg-danger/5 text-danger"
                      : "border-line/80 bg-canvas/70 text-ink/85"
                  }`}
                >
                  {outputText || (running ? "运行中…" : "（无结果）")}
                </pre>
              </div>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}
