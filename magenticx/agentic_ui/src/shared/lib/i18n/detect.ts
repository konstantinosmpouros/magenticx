/**
 * What "Auto" means (plan 54): the first browser language we ship, else
 * English. The stored choice, when there is one, wins over this (see
 * `initialLanguage` in ./index). Pure, so it is tested as a table.
 */
import { DEFAULT_UI_LANGUAGE, isUiLanguage } from "../consts/languages";
import type { UiLanguage } from "../types/i18n";

/** The first shipped language among BCP 47 tags (`el-GR` → `el`), or null. */
export function matchUiLanguage(tags: readonly string[]): UiLanguage | null {
  for (const tag of tags) {
    const primary = tag.trim().toLowerCase().split(/[-_]/)[0];
    if (isUiLanguage(primary)) return primary;
  }
  return null;
}

/** The browser's preferred languages, most preferred first. */
export function browserLanguageTags(): readonly string[] {
  try {
    if (typeof navigator === "undefined") return [];
    return navigator.languages?.length
      ? navigator.languages
      : navigator.language
        ? [navigator.language]
        : [];
  } catch {
    return [];
  }
}

/** What "Auto" means on this browser. */
export function browserUiLanguage(tags: readonly string[] = browserLanguageTags()): UiLanguage {
  return matchUiLanguage(tags) ?? DEFAULT_UI_LANGUAGE;
}
