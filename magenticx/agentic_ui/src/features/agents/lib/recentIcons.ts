/**
 * The icon picker's "Recent" row: the last icons picked in this browser, newest
 * first, in `localStorage`.
 *
 * Purely a convenience, like the draft autosave: every access is wrapped, and a
 * browser that blocks storage simply shows no Recent row. What is read back is
 * checked, since an earlier build or a person may have written it.
 */
import { toLucideIconName } from "@/shared/lib/lucideIcons";

export const RECENT_ICONS_KEY = "agent-icon-recent";
export const MAX_RECENT_ICONS = 8;

export function readRecentIcons(): string[] {
  try {
    const raw = window.localStorage.getItem(RECENT_ICONS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const names = parsed
      .map((value) => (typeof value === "string" ? toLucideIconName(value) : null))
      .filter((name): name is string => name !== null);
    return [...new Set(names)].slice(0, MAX_RECENT_ICONS);
  } catch {
    return [];
  }
}

/** `name` first, then the others it pushed down; at most `MAX_RECENT_ICONS`. */
export const withRecentIcon = (recent: readonly string[], name: string): string[] =>
  [name, ...recent.filter((other) => other !== name)].slice(0, MAX_RECENT_ICONS);

export function writeRecentIcons(names: readonly string[]): void {
  try {
    window.localStorage.setItem(RECENT_ICONS_KEY, JSON.stringify(names));
  } catch {
    // Storage blocked or full: the row just does not survive a reload.
  }
}
