import { useSyncExternalStore } from "react";

/**
 * How many of the sidebar's top entries (Artifacts, Plugins, Automations, …) fit,
 * given the window's height.
 *
 * Why: the top menu sits above the section lists (Workflows, Pinned, Chats),
 * and on a short window its 36px rows left the chat list two or three rows.
 * Entries that don't fit go behind a "More" row instead, so the past chats
 * keep a usable height.
 *
 * Why the window and not a measurement: the sidebar is full height, and its
 * other parts have fixed sizes. Measuring the chat list instead would feed
 * back on itself (hiding a row grows the list, which shows the row again).
 */

/** One top-menu row, in px (`!h-9`). */
const NAV_ROW_PX = 36;
/**
 * The height the rest of the sidebar keeps: brand, New chat, the section
 * headings, the context row, the account card and padding (~420px), plus room
 * for about six chats (~240px).
 */
const RESERVED_PX = 660;
/** Never fewer than this many rows: the first entry, and the More row. */
const MIN_SLOTS = 2;

function subscribe(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function windowHeight(): number {
  return window.innerHeight;
}

/** No window on the server: assume a tall one, so every entry shows. */
function serverHeight(): number {
  return Number.POSITIVE_INFINITY;
}

/**
 * The rows the top menu may use, between {@link MIN_SLOTS} and `total`.
 *
 * When the result is below `total`, the caller shows `result - 1` entries
 * and a More row holding the rest.
 */
export function navSlotsFor(height: number, total: number): number {
  const slots = Math.floor((height - RESERVED_PX) / NAV_ROW_PX);
  return Math.max(Math.min(total, MIN_SLOTS), Math.min(total, slots));
}

/** {@link navSlotsFor} for the live window height. */
export function useSidebarNavFit(total: number): number {
  const height = useSyncExternalStore(subscribe, windowHeight, serverHeight);
  return navSlotsFor(height, total);
}
