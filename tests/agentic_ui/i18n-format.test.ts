import { describe, expect, it } from "vitest";

import {
  formatBytes,
  formatDate,
  formatList,
  formatNumber,
  formatPercent,
  formatRelativeTime,
} from "@/shared/lib/i18n/format";

/** The Intl formatters follow the language they are given (plan 54). */
describe("i18n formatters", () => {
  it("formats numbers per locale", () => {
    expect(formatNumber(1234.5, undefined, "en")).toBe("1,234.5");
    expect(formatNumber(1234.5, undefined, "el-GR")).toBe("1.234,5");
    expect(formatPercent(0.25, 0, "en")).toBe("25%");
  });

  it("formats sizes in the largest unit", () => {
    expect(formatBytes(512, "en")).toBe("512 byte");
    expect(formatBytes(1536 * 1024, "en")).toBe("1.5 MB");
    expect(formatBytes(1536 * 1024, "el-GR")).toBe("1,5 MB");
  });

  it("formats dates in the language, not English", () => {
    const date = new Date(Date.UTC(2026, 11, 15, 12));
    expect(formatDate(date, { month: "long", timeZone: "UTC" }, "en")).toBe("December");
    expect(formatDate(date, { month: "long", timeZone: "UTC" }, "el-GR")).toBe("Δεκεμβρίου");
  });

  it("formats relative times and lists", () => {
    const now = Date.UTC(2026, 11, 15, 12);
    expect(formatRelativeTime(now - 5 * 60_000, now, "en")).toBe("5 minutes ago");
    expect(formatRelativeTime(now - 86_400_000, now, "el-GR")).toBe("χθες");
    expect(formatList(["a", "b", "c"], "conjunction", "en")).toBe("a, b, and c");
    expect(formatList(["a", "b", "c"], "conjunction", "el-GR")).toBe("a, b και c");
  });
});
