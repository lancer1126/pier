import type { ContentPart } from "../types/protocol";

/** Convert arbitrary tool result payloads into terminal-friendly text. */
export function extractToolText(value: unknown, depth = 0): string {
  if (depth > 5 || value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (Array.isArray(value)) {
    if (
      value.length > 0 &&
      value.every(
        (item) =>
          !!item &&
          typeof item === "object" &&
          (item as Record<string, unknown>).type === "text",
      )
    ) {
      return value
        .map((item) =>
          String((item as Record<string, unknown>).text ?? ""),
        )
        .filter((s) => s.length > 0)
        .join("\n");
    }
    const parts = value
      .map((item) => extractToolText(item, depth + 1))
      .filter((s) => s.length > 0);
    return parts.join("\n");
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    if (obj.content !== undefined) {
      const contentText = extractToolText(obj.content, depth + 1);
      if (contentText) return contentText;
    }
    if (typeof obj.output === "string") return obj.output;
    if (typeof obj.text === "string") return obj.text;
    if (typeof obj.stdout === "string" || typeof obj.stderr === "string") {
      const out = typeof obj.stdout === "string" ? obj.stdout : "";
      const err = typeof obj.stderr === "string" ? obj.stderr : "";
      return [out, err].filter(Boolean).join(out && err && !out.endsWith("\n") ? "\n" : "");
    }
    if (typeof obj.diff === "string") return obj.diff;
    if (obj.result !== undefined && obj.result !== value) {
      const nested = extractToolText(obj.result, depth + 1);
      if (nested) return nested;
    }
    try {
      return JSON.stringify(value, null, 2);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

export function extractToolExitCode(result: unknown): number | null | undefined {
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const obj = result as Record<string, unknown>;
    for (const key of ["exitCode", "exit_code"]) {
      const v = obj[key];
      if (typeof v === "number") return v;
      if (v === null) return null;
    }
    if (obj.details && typeof obj.details === "object") {
      const details = obj.details as Record<string, unknown>;
      for (const key of ["exitCode", "exit_code"]) {
        const v = details[key];
        if (typeof v === "number") return v;
        if (v === null) return null;
      }
    }
    if (obj.result !== undefined) return extractToolExitCode(obj.result);
  }
  if (typeof result === "string") {
    const m = /(?:exit\s*code|exit status|exited with)\s*[:=]?\s*(-?\d+)/i.exec(
      result,
    );
    if (m) return Number(m[1]);
  }
  return undefined;
}

export function contentPartsToText(parts: ContentPart[] | undefined): string {
  if (!parts) return "";
  return parts
    .filter((p): p is { type: "text"; text: string } => p.type === "text")
    .map((p) => p.text)
    .join("");
}

export function contentPartsThinking(parts: ContentPart[] | undefined): string {
  if (!parts) return "";
  return parts
    .filter(
      (p): p is { type: "thinking"; thinking: string } =>
        p.type === "thinking",
    )
    .map((p) => p.thinking)
    .join("\n\n");
}

export function summarizeToolArgs(toolName: string, args: unknown): string {
  if (!args || typeof args !== "object") {
    if (typeof args === "string") return truncate(args, 120);
    return "";
  }
  const obj = args as Record<string, unknown>;
  const preferred: Record<string, string[]> = {
    read: ["path", "file_path", "filePath"],
    edit: ["path", "file_path", "filePath"],
    write: ["path", "file_path", "filePath"],
    bash: ["command", "cmd"],
    grep: ["pattern", "query"],
    glob: ["pattern"],
    ls: ["path"],
    find: ["pattern", "path"],
  };
  const keys = preferred[toolName] ?? ["path", "file_path", "filePath", "command", "query", "pattern", "url"];
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return truncate(v.trim(), 120);
  }
  const firstEntry = Object.entries(obj).find(
    ([, v]) => typeof v === "string" || typeof v === "number" || typeof v === "boolean",
  );
  if (firstEntry) return `${firstEntry[0]}: ${truncate(String(firstEntry[1]), 100)}`;
  return truncate(JSON.stringify(obj), 120);
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
