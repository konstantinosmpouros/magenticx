/**
 * The i18n engine (plan 54): one i18next instance for the whole app.
 *
 * - `initI18n()` runs in `main.tsx` before the first render: it picks the
 *   language (stored choice → browser → English) and loads every namespace of
 *   it (and of English, the fallback) so no component ever renders a key.
 * - `applyLanguageChoice()` is the one way to switch: it loads the new
 *   language first, then switches, so there is never a half-switched frame.
 * - Outside React, import `i18n` and call `i18n.t("ns:key")`. Never call `t()`
 *   at module load: the string would freeze in the boot language.
 *
 * See docs/development/i18n.md for the conventions.
 */
import i18n, { type BackendModule, type Resource } from "i18next";
import { initReactI18next } from "react-i18next";

import { DEFAULT_UI_LANGUAGE, PSEUDO_LANGUAGE, uiLanguageInfo } from "../consts/languages";
import type { UiLanguageChoice } from "../types/i18n";
import { loadCatalogue, NAMESPACES } from "./catalogues";
import { browserUiLanguage } from "./detect";
import { pseudoCatalogue } from "./pseudo";
import { readStoredLanguage, writeStoredLanguage } from "./storage";

/** Loads a (language, namespace) catalogue from its lazy chunk; the pseudo-locale is English, transformed. */
const catalogueBackend: BackendModule = {
  type: "backend",
  init: () => {},
  read(language, namespace, callback) {
    const pseudo = language === PSEUDO_LANGUAGE;
    loadCatalogue(pseudo ? DEFAULT_UI_LANGUAGE : language, namespace).then(
      (catalogue) => callback(null, pseudo ? pseudoCatalogue(catalogue) : catalogue),
      (error: unknown) =>
        callback(error instanceof Error ? error : new Error(String(error)), false),
    );
  },
};

/** `<html lang dir>` follow the language: screen readers, hyphenation and Greek `uppercase` need it. */
function syncDocument(language: string): void {
  if (typeof document === "undefined") return;
  const info = uiLanguageInfo(language === PSEUDO_LANGUAGE ? DEFAULT_UI_LANGUAGE : language);
  document.documentElement.lang = info.code;
  document.documentElement.dir = info.dir;
}

/** The language to start in: the stored choice, else the browser's, else English. */
export function initialLanguage(): string {
  return readStoredLanguage() ?? browserUiLanguage();
}

type InitOptions = {
  /** Start in this language instead of detecting one (tests). */
  lng?: string;
  /** Bundled catalogues: no backend, synchronous init (tests). */
  resources?: Resource;
};

/** Start i18next. Resolves once the starting language (and English) are loaded. */
export async function initI18n(options: InitOptions = {}): Promise<void> {
  if (i18n.isInitialized) {
    if (options.resources) {
      for (const [lng, namespaces] of Object.entries(options.resources)) {
        for (const [ns, catalogue] of Object.entries(namespaces))
          i18n.addResourceBundle(lng, ns, catalogue, true, true);
      }
    }
    if (options.lng && options.lng !== i18n.language) await i18n.changeLanguage(options.lng);
    return;
  }
  i18n.on("languageChanged", syncDocument);
  if (!options.resources) i18n.use(catalogueBackend);
  await i18n.use(initReactI18next).init({
    lng: options.lng ?? initialLanguage(),
    fallbackLng: DEFAULT_UI_LANGUAGE,
    load: "currentOnly",
    ns: options.resources
      ? Object.keys(options.resources[DEFAULT_UI_LANGUAGE] ?? {})
      : [...NAMESPACES],
    defaultNS: "common",
    fallbackNS: false,
    resources: options.resources,
    initAsync: !options.resources,
    returnNull: false,
    // React escapes what it renders. Never put a translation into
    // dangerouslySetInnerHTML; rich text goes through <Trans> with named tags.
    interpolation: { escapeValue: false },
    // Everything is loaded before render and before a switch, so nothing suspends.
    react: { useSuspense: false },
  });
  syncDocument(i18n.language);
}

/**
 * Switch the interface language: load it, then switch, then remember the
 * choice on this device. "auto" forgets the choice and follows the browser.
 * Saving it to the account is the caller's (`useUiLanguage`).
 */
export async function applyLanguageChoice(
  choice: UiLanguageChoice | typeof PSEUDO_LANGUAGE,
): Promise<void> {
  const language = choice === "auto" ? browserUiLanguage() : choice;
  await i18n.loadLanguages(language);
  await i18n.changeLanguage(language);
  writeStoredLanguage(choice === "auto" ? null : choice);
}

/** The `Intl` locale for the language on screen (dates, numbers, plurals). */
export function currentIntlLocale(): string {
  const language = i18n.resolvedLanguage ?? i18n.language ?? DEFAULT_UI_LANGUAGE;
  return uiLanguageInfo(language === PSEUDO_LANGUAGE ? DEFAULT_UI_LANGUAGE : language).intlLocale;
}

export { i18n };
