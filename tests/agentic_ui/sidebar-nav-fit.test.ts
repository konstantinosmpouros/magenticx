/**
 * The sidebar's top menu gives way on a short window (useSidebarNavFit): the
 * bottom entries go behind a More row so the chat list keeps its room.
 */
import { describe, expect, it } from "vitest";
import { navSlotsFor } from "@/features/chat/hooks/useSidebarNavFit";

describe("navSlotsFor", () => {
  it("shows every entry on a tall window", () => {
    expect(navSlotsFor(1200, 5)).toBe(5);
    expect(navSlotsFor(Number.POSITIVE_INFINITY, 5)).toBe(5);
  });

  it("uses fewer rows as the window gets shorter", () => {
    expect(navSlotsFor(820, 5)).toBe(4);
    expect(navSlotsFor(760, 5)).toBe(2);
  });

  it("always keeps the first entry and the More row", () => {
    expect(navSlotsFor(400, 5)).toBe(2);
    expect(navSlotsFor(400, 1)).toBe(1);
  });
});
