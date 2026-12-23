import type { PluginsShow } from "@/shared/lib/types";

/**
 * Per-browser memory of the Plugins filter's Show choice (everything, only
 * what is installed, only the rest): the user leaves it on, so the page opens
 * with it on next time, until they take it off. The URL's `show` wins over it
 * (a link says what it opens). Nothing user-identifying is stored.
 */

const KEY = "mx_plugins_show";

/** Who re-reads the choice when it changes: on the bare URL it is the only thing that does. */
const listeners = new Set<() => void>();

/** Subscribe to changes of the remembered choice (for `useSyncExternalStore`). */
export function subscribePluginsShow(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const SHOW_OPTIONS: readonly PluginsShow[] = ["all", "installed", "new"];

export const isPluginsShow = (value: string | null): value is PluginsShow =>
  value !== null && (SHOW_OPTIONS as readonly string[]).includes(value);

/** The remembered choice; never set, unknown or storage unavailable reads as everything. */
export function loadPluginsShow(): PluginsShow {
  try {
    const stored = localStorage.getItem(KEY);
    return isPluginsShow(stored) ? stored : "all";
  } catch {
    return "all";
  }
}

export function savePluginsShow(show: PluginsShow): void {
  try {
    localStorage.setItem(KEY, show);
  } catch {
    // localStorage unavailable: the URL still holds it for this visit
  }
  listeners.forEach((listener) => listener());
}
