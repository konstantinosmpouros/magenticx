/**
 * Keeps this device's interface language in step with the account (plan 54).
 *
 * Once per signed-in user (sign-in, reload, account switch):
 * - the account has a language that differs from the device's → switch to it;
 * - the account has none but this device has a pick (made on the login page,
 *   or before the account stored one) → save that pick to the account;
 * - neither → nothing ("Auto" follows the browser).
 * Failures are quiet: the device keeps what it shows.
 */
import { useEffect } from "react";

import { getUiLanguage, setUiLanguage } from "@/shared/lib/api";
import { isUiLanguage } from "@/shared/lib/consts";
import { applyLanguageChoice } from "@/shared/lib/i18n";
import { readStoredLanguage } from "@/shared/lib/i18n/storage";

export function useUiLanguageSync(userId: string | null): void {
  useEffect(() => {
    if (!userId) return;
    let cancelled = false;
    getUiLanguage(userId)
      .then(async (account) => {
        if (cancelled) return;
        const device = readStoredLanguage();
        if (account) {
          if (account !== device) await applyLanguageChoice(account);
        } else if (isUiLanguage(device)) {
          await setUiLanguage(userId, device);
        }
      })
      .catch(() => {
        // Offline or rate-limited: the next load tries again.
      });
    return () => {
      cancelled = true;
    };
  }, [userId]);
}
