import { describe, expect, it } from "vitest";
import { formatDurationZh, formatMessageTime, formatUpdatedAt } from "./format";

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

describe("formatMessageTime", () => {
  it("formats same-day timestamp as HH:mm", () => {
    const ts = new Date(2026, 11, 21, 9, 5).getTime();
    const now = new Date(2026, 11, 21, 11, 42).getTime();
    expect(formatMessageTime(ts, now)).toBe("09:05");
  });

  it("formats same-year earlier day with month and day", () => {
    const ts = new Date(2026, 11, 18, 16, 5).getTime();
    const now = new Date(2026, 11, 21, 11, 42).getTime();
    expect(formatMessageTime(ts, now)).toBe("12月18日 16:05");
  });

  it("formats previous-year timestamp with full year", () => {
    const ts = new Date(2025, 11, 18, 16, 5).getTime();
    const now = new Date(2026, 11, 21, 11, 42).getTime();
    expect(formatMessageTime(ts, now)).toBe("2025年12月18日 16:05");
  });
});

describe("formatDurationZh", () => {
  it("formats seconds and minutes cleanly", () => {
    expect(formatDurationZh(9000)).toBe("9秒");
    expect(formatDurationZh(131000)).toBe("2分11秒");
    expect(formatDurationZh(120000)).toBe("2分");
    expect(formatDurationZh(3720000)).toBe("1小时2分");
  });
});
