import { describe, expect, it } from "vitest";
import {
  computeEditDiff,
  generateLineDiff,
  parseUnifiedDiff,
} from "./diff";
import { extractToolText } from "./toolFormat";

describe("diff helpers", () => {
  it("generates a line diff from oldText/newText", () => {
    const diff = generateLineDiff("a\nb\nc\n", "a\nB\nc\nd\n");
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);
    expect(diff.lines.filter((l) => l.type === "del").map((l) => l.content)).toEqual([
      "b",
    ]);
    expect(diff.lines.filter((l) => l.type === "add").map((l) => l.content)).toEqual([
      "B",
      "d",
    ]);
    const contexts = diff.lines.filter((l) => l.type === "context");
    expect(contexts.map((l) => l.content)).toEqual(["a", "c"]);
    expect(contexts[0]).toMatchObject({ oldLine: 1, newLine: 1 });
  });

  it("parses a unified diff with line numbers and stats", () => {
    const text = [
      "diff --git a/a.ts b/a.ts",
      "--- a/a.ts",
      "+++ b/a.ts",
      "@@ -1,3 +1,4 @@",
      " const a = 1;",
      "-const b = 2;",
      "+const b = 3;",
      "+const c = 4;",
      " export {};",
    ].join("\n");
    const diff = parseUnifiedDiff(text);
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);
    expect(diff.lines.map((l) => l.type)).toEqual([
      "hunk",
      "context",
      "del",
      "add",
      "add",
      "context",
    ]);
    expect(diff.lines[0].content).toContain("@@ -1,3 +1,4 @@");
    expect(diff.lines[2]).toMatchObject({ content: "const b = 2;", oldLine: 2 });
    expect(diff.lines[3]).toMatchObject({ content: "const b = 3;", newLine: 2 });
    expect(diff.lines[4]).toMatchObject({ content: "const c = 4;", newLine: 3 });
    expect(diff.lines[5]).toMatchObject({
      content: "export {};",
      oldLine: 3,
      newLine: 4,
    });
  });

  it("prefers a unified diff returned in edit tool result", () => {
    const result = {
      content: [
        {
          type: "text",
          text: "@@ -1 +1 @@\n-old\n+new\n",
        },
      ],
    };
    const diff = computeEditDiff(
      { path: "/repo/a.ts", oldText: "old", newText: "new" },
      result,
    );
    expect(diff.source).toBe("unified");
    expect(diff.additions).toBe(1);
    expect(diff.deletions).toBe(1);
    expect(diff.lines.find((l) => l.type === "add")?.content).toBe("new");
  });

  it("falls back to inline oldText/newText and supports multiple edits", () => {
    const single = computeEditDiff(
      { path: "/repo/a.ts", oldText: "one\ntwo", newText: "one\nTWO" },
      undefined,
    );
    expect(single.source).toBe("inline");
    expect(single.additions).toBe(1);
    expect(single.deletions).toBe(1);

    const multi = computeEditDiff(
      {
        path: "/repo/a.ts",
        edits: [
          { oldText: "a", newText: "b" },
          { oldText: "c", newText: "d\ne" },
        ],
      },
      undefined,
    );
    expect(multi.source).toBe("inline");
    expect(multi.additions).toBe(3);
    expect(multi.deletions).toBe(2);
  });

  it("returns none when no diff data exists", () => {
    const diff = computeEditDiff({ path: "/repo/a.ts" }, "ok");
    expect(diff.source).toBe("none");
    expect(diff.lines).toHaveLength(0);
    expect(diff.additions).toBe(0);
    expect(diff.deletions).toBe(0);
  });
});

describe("extractToolText", () => {
  it("normalizes common tool result shapes", () => {
    expect(extractToolText("plain")).toBe("plain");
    expect(
      extractToolText({
        content: [
          { type: "text", text: "line 1" },
          { type: "text", text: "line 2" },
        ],
      }),
    ).toBe("line 1\nline 2");
    expect(extractToolText({ stdout: "out", stderr: "err" })).toBe("out\nerr");
  });
});
