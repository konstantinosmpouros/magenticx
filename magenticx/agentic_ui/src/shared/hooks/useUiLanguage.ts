/**
 * The interface language for a component (plan 54): what is on screen, what
 * the user picked, and how to pick another.
 *
 * `select` switches at once (after loading the language), remembers the pick
 * on this device, and — when someone is signed in — saves it to the account.
 * A failed save keeps the language on this device and rejects with
 * `UiLanguageSaveError`, so the caller can say "saved on this device only".
 */
import { useCallback, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { setUiLanguage } from "@/shared/lib/api";
import { DEFAULT_UI_LANGUAGE, isUiLanguage } from "@/shared/lib/consts";
import { applyLanguageChoice } from "@/shared/lib/i18n";
import { readStoredLanguage, subscribeStoredLanguage } from "@/shared/lib/i18n/storage";
import type { UiLanguage, UiLanguageChoice } from "@/shared/lib/types";

/** The language switched on this device, but the account did not store it. */
export class UiLanguageSaveError extends Error {
  readonly reason: unknown;

  constructor(reason: unknown) {
    super("The language could not be saved to the account");
    this.name = "UiLanguageSaveError";
    this.reason = reason;
  }
}

export function useUiLanguage(userId: string | null) {
  const { i18n } = useTranslation();
  const stored = useSyncExternalStore(subscribeStoredLanguage, readStoredLanguage, () => null);
  const choice: UiLanguageChoice = isUiLanguage(stored) ? stored : "auto";
  const shown = i18n.resolvedLanguage ?? i18n.language;
  const language: UiLanguage = isUiLanguage(shown) ? shown : DEFAULT_UI_LANGUAGE;

  const select = useCallback(
    async (next: UiLanguageChoice) => {
      await applyLanguageChoice(next);
      if (!userId) return;
      try {
        await setUiLanguage(userId, next === "auto" ? null : next);
      } catch (error) {
        throw new UiLanguageSaveError(error);
      }
    },
    [userId],
  );

  return { language, choice, select };
}
