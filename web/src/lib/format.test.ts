import { describe, expect, it } from "vitest";
import { formatUpdatedAt } from "./format";

describe("formatUpdatedAt", () => {
  it("formats same-year timestamps as 更新于 12月11日, 16:05", () => {
    const iso = new Date(2025, 11, 11, 16, 5).toISOString();
    const now = new Date(2025, 11, 20, 9, 0).getTime();
    expect(formatUpdatedAt(iso, now)).toBe("更新于 12月11日, 16:05");
  });

  it("includes the year for timestamps from another year", () => {
    const iso = new Date(2024, 0, 3, 8, 9).toISOString();
    const now = new Date(2025, 5, 1).getTime();
    expect(formatUpdatedAt(iso, now)).toBe("更新于 2024年1月3日, 08:09");
  });

  it("returns empty string for invalid input", () => {
    expect(formatUpdatedAt("not-a-date")).toBe("");
  });
});
