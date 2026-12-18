import { diffLines } from "diff";

export type DiffLineType = "add" | "del" | "context" | "hunk";

export interface DiffLine {
  type: DiffLineType;
  content: string;
  oldLine?: number;
  newLine?: number;
}

export interface ParsedDiff {
  lines: DiffLine[];
  additions: number;
  deletions: number;
}

export type EditDiffSource = "unified" | "inline" | "none";

export interface EditDiffResult extends ParsedDiff {
  source: EditDiffSource;
}

function splitValueLines(value: string): string[] {
  if (value === "") return [];
  const normalized = value.endsWith("\n") ? value.slice(0, -1) : value;
  return normalized.split(/\r?\n/);
}

/** Generate a line-level diff from two text blobs using jsdiff. */
export function generateLineDiff(
  oldText: string,
  newText: string,
): ParsedDiff {
  const changes = diffLines(oldText ?? "", newText ?? "", { newlineIsToken: false });
  const lines: DiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;

  for (const change of changes) {
    const parts = splitValueLines(change.value);
    if (change.added) {
      for (const content of parts) {
        lines.push({ type: "add", content, newLine });
        newLine += 1;
        additions += 1;
      }
    } else if (change.removed) {
      for (const content of parts) {
        lines.push({ type: "del", content, oldLine });
        oldLine += 1;
        deletions += 1;
      }
    } else {
      for (const content of parts) {
        lines.push({ type: "context", content, oldLine, newLine });
        oldLine += 1;
        newLine += 1;
      }
    }
  }

  return { lines, additions, deletions };
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/;

/** Parse a unified diff (git/patch style) into displayable line records. */
export function parseUnifiedDiff(text: string): ParsedDiff {
  const lines: DiffLine[] = [];
  let additions = 0;
  let deletions = 0;
  let oldLine = 1;
  let newLine = 1;
  let inHunk = false;

  for (const rawLine of (text ?? "").split(/\r?\n/)) {
    if (rawLine.startsWith("diff --git ")) {
      inHunk = false;
      continue;
    }
    if (
      rawLine.startsWith("index ") ||
      rawLine.startsWith("new file mode ") ||
      rawLine.startsWith("deleted file mode ") ||
      rawLine.startsWith("similarity index ") ||
      rawLine.startsWith("rename from ") ||
      rawLine.startsWith("rename to ")
    ) {
      continue;
    }
    if (rawLine.startsWith("--- ") && !inHunk) continue;
    if (rawLine.startsWith("+++ ") && !inHunk) continue;

    const hunkMatch = HUNK_RE.exec(rawLine);
    if (hunkMatch) {
      inHunk = true;
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      lines.push({ type: "hunk", content: rawLine });
      continue;
    }

    if (rawLine.startsWith("\\ No newline at end of file")) continue;

    if (rawLine.startsWith("+")) {
      lines.push({ type: "add", content: rawLine.slice(1), newLine });
      newLine += 1;
      additions += 1;
      continue;
    }
    if (rawLine.startsWith("-")) {
      lines.push({ type: "del", content: rawLine.slice(1), oldLine });
      oldLine += 1;
      deletions += 1;
      continue;
    }
    if (rawLine.startsWith(" ")) {
      lines.push({
        type: "context",
        content: rawLine.slice(1),
        oldLine,
        newLine,
      });
      oldLine += 1;
      newLine += 1;
      continue;
    }

    // Outside a hunk, ignore trailing metadata lines (e.g. commit messages).
    if (!inHunk) continue;
    if (rawLine === "") {
      lines.push({ type: "context", content: "", oldLine, newLine });
      oldLine += 1;
      newLine += 1;
    }
  }

  return { lines, additions, deletions };
}

function textFromUnknown(value: unknown, depth = 0): string | null {
  if (depth > 4 || value === null || value === undefined) return null;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const chunks = value
      .map((item) => textFromUnknown(item, depth + 1))
      .filter((s): s is string => !!s);
    return chunks.length > 0 ? chunks.join("\n") : null;
  }
  if (typeof value === "object") {
    const obj = value as Record<string, unknown>;
    for (const key of ["diff", "patch", "unifiedDiff", "output", "text", "stdout"]) {
      const v = obj[key];
      if (typeof v === "string" && v.length > 0) return v;
    }
    if (obj.content !== undefined) {
      const contentText = textFromUnknown(obj.content, depth + 1);
      if (contentText) return contentText;
    }
    if (obj.result !== undefined) {
      const resultText = textFromUnknown(obj.result, depth + 1);
      if (resultText) return resultText;
    }
  }
  return null;
}

function looksLikeUnifiedDiff(text: string): boolean {
  if (/^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m.test(text)) return true;
  if (/^--- .*\n\+\+\+ /m.test(text)) return true;
  const rows = text.split(/\r?\n/);
  let hasRemoved = false;
  let hasAdded = false;
  for (const row of rows) {
    if (/^-[^-]/.test(row) || row === "-") hasRemoved = true;
    else if (/^\+[^+]/.test(row) || row === "+") hasAdded = true;
  }
  return hasRemoved || hasAdded;
}

interface EditChunk {
  oldText: string;
  newText: string;
}

function readEditChunks(args: unknown): EditChunk[] {
  if (!args || typeof args !== "object") return [];
  const obj = args as Record<string, unknown>;
  const chunks: EditChunk[] = [];
  if (typeof obj.oldText === "string" && typeof obj.newText === "string") {
    chunks.push({ oldText: obj.oldText, newText: obj.newText });
  }
  if (Array.isArray(obj.edits)) {
    for (const edit of obj.edits) {
      if (
        edit &&
        typeof edit === "object" &&
        typeof (edit as Record<string, unknown>).oldText === "string" &&
        typeof (edit as Record<string, unknown>).newText === "string"
      ) {
        const e = edit as Record<string, unknown>;
        chunks.push({
          oldText: e.oldText as string,
          newText: e.newText as string,
        });
      }
    }
  }
  return chunks;
}

/**
 * Resolve the best available diff for an `edit` tool card:
 * unified diff from tool result/args first, then oldText/newText comparison.
 */
export function computeEditDiff(args: unknown, result?: unknown): EditDiffResult {
  const candidates: string[] = [];
  const fromResult = textFromUnknown(result);
  if (fromResult) candidates.push(fromResult);
  if (args && typeof args === "object") {
    const obj = args as Record<string, unknown>;
    if (typeof obj.diff === "string") candidates.push(obj.diff);
  }
  for (const candidate of candidates) {
    if (looksLikeUnifiedDiff(candidate)) {
      const parsed = parseUnifiedDiff(candidate);
      if (parsed.lines.length > 0) {
        return { ...parsed, source: "unified" };
      }
    }
  }

  const chunks = readEditChunks(args);
  if (chunks.length > 0) {
    const lines: DiffLine[] = [];
    let additions = 0;
    let deletions = 0;
    let oldOffset = 0;
    let newOffset = 0;
    for (const chunk of chunks) {
      const parsed = generateLineDiff(chunk.oldText, chunk.newText);
      for (const line of parsed.lines) {
        if (line.type === "hunk") {
          lines.push({ ...line });
          continue;
        }
        lines.push({
          ...line,
          oldLine: line.oldLine !== undefined ? line.oldLine + oldOffset : undefined,
          newLine: line.newLine !== undefined ? line.newLine + newOffset : undefined,
        });
      }
      oldOffset += countLines(chunk.oldText);
      newOffset += countLines(chunk.newText);
      additions += parsed.additions;
      deletions += parsed.deletions;
    }
    return { lines, additions, deletions, source: "inline" };
  }

  return { lines: [], additions: 0, deletions: 0, source: "none" };
}

function countLines(text: string): number {
  if (!text) return 0;
  const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
  return normalized.split(/\r?\n/).length;
}
