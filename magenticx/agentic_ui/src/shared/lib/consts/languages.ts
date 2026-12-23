/**
 * The interface languages the UI ships (plan 54): the one list the Language
 * dialog, detection and the `Intl` formatters read.
 *
 * Adding a language = one entry here, the bridge's `UI_LANGUAGES`, and a
 * `<code>.json` beside every `en.json` (see docs/development/i18n.md).
 */
import type { UiLanguage, UiLanguageInfo } from "../types/i18n";

export const UI_LANGUAGES: readonly UiLanguageInfo[] = [
  { code: "en", nativeName: "English", englishName: "English", dir: "ltr", intlLocale: "en" },
  { code: "el", nativeName: "Ελληνικά", englishName: "Greek", dir: "ltr", intlLocale: "el-GR" },
  { code: "de", nativeName: "Deutsch", englishName: "German", dir: "ltr", intlLocale: "de-DE" },
  { code: "es", nativeName: "Español", englishName: "Spanish", dir: "ltr", intlLocale: "es-ES" },
  { code: "fr", nativeName: "Français", englishName: "French", dir: "ltr", intlLocale: "fr-FR" },
  { code: "it", nativeName: "Italiano", englishName: "Italian", dir: "ltr", intlLocale: "it-IT" },
  { code: "pt", nativeName: "Português", englishName: "Portuguese", dir: "ltr", intlLocale: "pt-BR" },
];

/** The source language: every key exists in it, and it is the fallback for a missing one. */
export const DEFAULT_UI_LANGUAGE: UiLanguage = "en";

/**
 * The pseudo-locale (accented, ~35% longer, bracketed English) for spotting
 * untranslated strings and clipped labels in screenshots. Never listed in the
 * dialog; set it with `localStorage.setItem("mx_ui_language", "en-XA")`.
 */
export const PSEUDO_LANGUAGE = "en-XA";

export const UI_LANGUAGE_CODES: readonly UiLanguage[] = UI_LANGUAGES.map(
  (language) => language.code,
);

/** The registry row for a code; unknown codes get the default language's. */
export function uiLanguageInfo(code: string | null | undefined): UiLanguageInfo {
  return UI_LANGUAGES.find((language) => language.code === code) ?? UI_LANGUAGES[0];
}

/** Narrow an untrusted string (storage, the wire) to a shipped language. */
export function isUiLanguage(value: unknown): value is UiLanguage {
  return typeof value === "string" && (UI_LANGUAGE_CODES as readonly string[]).includes(value);
}

/**
 * The product name. A brand name is never translated (docs/development/i18n.md
 * § Glossary), so translated components render it from here instead of as
 * JSX text, which the i18n lint ratchet would flag.
 */
export const PRODUCT_NAME = "magenticX";

/** The platform's own pet, the orb with a face (shared/ui/companion.tsx): a name, never translated. */
export const PET_NAME = "Orbi";
