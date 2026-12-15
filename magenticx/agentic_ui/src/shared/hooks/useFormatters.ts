/**
 * The `Intl` formatters (shared/lib/i18n/format) bound to the language on
 * screen (plan 54). The component re-renders when the language changes, so a
 * date or number never stays in the old language.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import { currentIntlLocale } from "@/shared/lib/i18n";
import {
  formatBytes,
  formatCompactNumber,
  formatDate,
  formatDateTime,
  formatList,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  formatTime,
} from "@/shared/lib/i18n/format";

export function useFormatters() {
  // Subscribes to language changes, so the locale below is re-read on a switch.
  useTranslation();
  const locale = currentIntlLocale();
  return useMemo(() => {
    return {
      locale,
      date: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) =>
        formatDate(value, options, locale),
      time: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) =>
        formatTime(value, options, locale),
      dateTime: (value: Date | string | number, options?: Intl.DateTimeFormatOptions) =>
        formatDateTime(value, options, locale),
      number: (value: number, options?: Intl.NumberFormatOptions) =>
        formatNumber(value, options, locale),
      compact: (value: number) => formatCompactNumber(value, locale),
      percent: (fraction: number, digits?: number) => formatPercent(fraction, digits, locale),
      bytes: (bytes: number) => formatBytes(bytes, locale),
      relative: (value: Date | string | number, now?: Date | number) =>
        formatRelativeTime(value, now, locale),
      list: (items: readonly string[], type?: Intl.ListFormatType) =>
        formatList(items, type, locale),
    };
  }, [locale]);
}
