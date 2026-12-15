/**
 * The device's copy of the interface language (plan 54): `localStorage`
 * `mx_ui_language`. It paints the first frame in the right language before
 * anyone is signed in, and carries a pick made on the login page into the
 * account. Absent = "Auto" (follow the browser).
 *
 * Untrusted like all storage: anything but a shipped code (or the pseudo-locale)
 * reads as absent.
 */
import { isUiLanguage, PSEUDO_LANGUAGE } from "../consts/languages";
import type { UiLanguage } from "../types/i18n";

export const UI_LANGUAGE_STORAGE_KEY = "mx_ui_language";

/** A stored choice: a shipped language, or the dev-only pseudo-locale. */
export type StoredUiLanguage = UiLanguage | typeof PSEUDO_LANGUAGE;

const listeners = new Set<() => void>();

/** The stored language, or null for "Auto" (also when storage is unavailable). */
export function readStoredLanguage(): StoredUiLanguage | null {
  try {
    const value = window.localStorage.getItem(UI_LANGUAGE_STORAGE_KEY);
    if (value === PSEUDO_LANGUAGE) return PSEUDO_LANGUAGE;
    return isUiLanguage(value) ? value : null;
  } catch {
    return null;
  }
}

/** Store a language, or null to go back to "Auto". Subscribers hear about it. */
export function writeStoredLanguage(value: StoredUiLanguage | null): void {
  try {
    if (value === null) window.localStorage.removeItem(UI_LANGUAGE_STORAGE_KEY);
    else window.localStorage.setItem(UI_LANGUAGE_STORAGE_KEY, value);
  } catch {
    // Private mode or storage full: the choice still applies to this page.
  }
  listeners.forEach((listener) => listener());
}

/** For `useSyncExternalStore`: re-read when this tab writes the choice. */
export function subscribeStoredLanguage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
