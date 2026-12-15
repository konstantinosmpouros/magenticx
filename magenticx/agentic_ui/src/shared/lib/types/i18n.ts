/**
 * Interface-language contracts (plan 54).
 *
 * The UI language is chrome, not content: it changes what the app says, never
 * what the user or an agent wrote, and never the agent's reply language.
 */

/** A language the UI ships. Mirrors the bridge's `UI_LANGUAGES` (a test keeps them equal). */
export type UiLanguage = "en" | "el" | "de" | "es" | "fr" | "it" | "pt";

/** What the user picked in the Language dialog: a language, or "auto" (follow the browser). */
export type UiLanguageChoice = UiLanguage | "auto";

/** One row of the language registry (`consts/languages.ts`). */
export type UiLanguageInfo = {
  code: UiLanguage;
  /** The language's name in itself ("Ελληνικά"): what the dialog leads with. */
  nativeName: string;
  /** Its English name, shown muted beside the native one when they differ. */
  englishName: string;
  dir: "ltr" | "rtl";
  /** The BCP 47 tag handed to `Intl.*` (dates, numbers, plurals). */
  intlLocale: string;
  /** Not every string is translated yet: the dialog shows a "Beta" chip. */
  beta?: boolean;
};
