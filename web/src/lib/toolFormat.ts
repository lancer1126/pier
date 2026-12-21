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

export type BashCommandCategory =
  | "read"
  | "edit"
  | "search"
  | "find"
  | "test"
  | "build"
  | "git"
  | "exec";

function stripShellPrefixes(segment: string): string {
  let s = segment.trim();
  // Strip leading VAR=VALUE assignments and sudo/env/nohup wrappers.
  while (s) {
    const envMatch = /^[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|\S+)\s+/.exec(
      s,
    );
    if (envMatch) {
      s = s.slice(envMatch[0].length).trimStart();
      continue;
    }
    const wrapMatch = /^(?:sudo|env|command|time|nice|nohup)\s+/.exec(s);
    if (wrapMatch) {
      s = s.slice(wrapMatch[0].length).trimStart();
      continue;
    }
    break;
  }
  return s;
}

function classifySingleSegment(rawSegment: string): BashCommandCategory | null {
  const seg = stripShellPrefixes(rawSegment);
  if (!seg) return null;

  // Ignore pure shell setup statements when chained with real commands.
  if (/^(?:export|cd|set|unset|ulimit|umask|pushd|popd|source|\.)\b/.test(seg)) {
    return null;
  }

  // Test commands (check before generic runners like go/npm/make/npx).
  if (
    /^(?:go\s+test|pytest|vitest|jest|mocha|cargo\s+test|make\s+test|(?:npm|pnpm|yarn)\s+(?:run\s+)?test|npx\s+(?:vitest|jest|playwright)|(?:python3?|uv\s+run)\s+(?:-m\s+)?pytest)\b/.test(
      seg,
    )
  ) {
    return "test";
  }

  // Build / lint / typecheck commands.
  if (
    /^(?:go\s+(?:build|vet|generate)|tsc|npx\s+tsc|eslint|npx\s+eslint|ruff|mypy|flake8|cargo\s+(?:build|check|clippy)|vite\s+build|(?:npm|pnpm|yarn)\s+run\s+(?:build|lint|typecheck|check)|make(?:\s+(?:build|check|lint))?)\b/.test(
      seg,
    )
  ) {
    return "build";
  }

  // Git commands (git grep counts as search).
  if (/^git\s+grep\b/.test(seg)) return "search";
  if (/^git\b/.test(seg)) return "git";

  // Search content.
  if (/^(?:grep|egrep|fgrep|rg|ag|ack)\b/.test(seg)) {
    return "search";
  }

  // Edit / write / file mutations.
  if (
    /^(?:sed\s+[^\n]*-i|tee|mkdir|touch|cp|mv|rm|rmdir|chmod|chown|ln|patch|apply_patch)\b/.test(
      seg,
    )
  ) {
    return "edit";
  }
  // Shell output redirection to a real file (excluding 2>&1 and /dev/null).
  if (/(?:^|[^0-9&])>>?\s*(?!&|\/dev\/null\b)\S+/.test(seg)) {
    return "edit";
  }

  // Read file contents.
  if (/^(?:cat|head|tail|less|more|nl|bat|sed\s+-n|awk)\b/.test(seg)) {
    return "read";
  }

  // Find / list / inspect files.
  if (/^(?:find|fd|ls|ll|la|tree|locate|which|whereis|stat|file|wc|du)\b/.test(seg)) {
    return "find";
  }

  return "exec";
}

/**
 * Classifies a bash command string into a fine-grained action category
 * (read / edit / search / find / test / build / git), falling back to "exec".
 */
export function classifyBashCommand(command: string | undefined): BashCommandCategory {
  if (!command || !command.trim()) return "exec";

  // Split chained commands on &&, ||, ;, or newline while keeping pipes together.
  const segments = command
    .split(/\s*(?:&&|\|\||;|\n)\s*/)
    .map((s) => s.trim())
    .filter(Boolean);

  const categories: BashCommandCategory[] = [];
  for (const seg of segments) {
    // Only inspect the first command in a pipeline (e.g. `cat foo | head -50` -> read).
    const headOfPipe = seg.split(/\s*\|\s*/)[0] ?? seg;
    const cat = classifySingleSegment(headOfPipe);
    if (cat) categories.push(cat);
  }

  if (categories.length === 0) return "exec";
  // If a chain includes running tests (e.g. `tsc --noEmit && vitest --run`), surface "test".
  if (categories.includes("test")) return "test";
  return categories[0];
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
