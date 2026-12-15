/**
 * Dates, numbers, sizes, lists and relative times in the interface language
 * (plan 54). Every user-visible formatted value goes through here instead of a
 * bare `toLocaleString()` or a hard-coded `"en-US"`.
 *
 * Each function takes an optional locale; without one it uses the language on
 * screen (`currentIntlLocale`). In a component, prefer `useFormatters()`
 * (shared/hooks), which re-renders when the language changes. The time zone is
 * always the browser's: only the language changes.
 *
 * `Intl` instances are cached per (locale, options): building one is far
 * costlier than using it.
 */
import { currentIntlLocale } from "./index";

const cache = new Map<string, unknown>();

function cached<T>(kind: string, locale: string, options: object | undefined, build: () => T): T {
  const key = `${kind}|${locale}|${options ? JSON.stringify(options) : ""}`;
  let instance = cache.get(key) as T | undefined;
  if (!instance) {
    instance = build();
    cache.set(key, instance);
  }
  return instance;
}

function toDate(value: Date | string | number): Date {
  return value instanceof Date ? value : new Date(value);
}

/** A date (default: "15 Dec 2026" / "15 Δεκ 2026"). */
export function formatDate(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium" },
  locale = currentIntlLocale(),
): string {
  return cached("date", locale, options, () => new Intl.DateTimeFormat(locale, options)).format(
    toDate(value),
  );
}

/** A time of day (default: short, e.g. "14:05" / "2:05 PM" per the locale). */
export function formatTime(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions = { timeStyle: "short" },
  locale = currentIntlLocale(),
): string {
  return cached("time", locale, options, () => new Intl.DateTimeFormat(locale, options)).format(
    toDate(value),
  );
}

/** A date and time (default: medium date + short time). */
export function formatDateTime(
  value: Date | string | number,
  options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
  locale = currentIntlLocale(),
): string {
  return cached("datetime", locale, options, () => new Intl.DateTimeFormat(locale, options)).format(
    toDate(value),
  );
}

/** A number with the locale's separators ("1,234.5" / "1.234,5"). */
export function formatNumber(
  value: number,
  options?: Intl.NumberFormatOptions,
  locale = currentIntlLocale(),
): string {
  return cached("number", locale, options, () => new Intl.NumberFormat(locale, options)).format(
    value,
  );
}

/** A short number: 1.2K, 3.4M (Greek: 1,2 χιλ.). */
export function formatCompactNumber(value: number, locale = currentIntlLocale()): string {
  return formatNumber(value, { notation: "compact", maximumFractionDigits: 1 }, locale);
}

/** A fraction as a percentage: 0.42 → "42%". */
export function formatPercent(
  fraction: number,
  maximumFractionDigits = 0,
  locale = currentIntlLocale(),
): string {
  return formatNumber(fraction, { style: "percent", maximumFractionDigits }, locale);
}

const BYTE_UNITS = ["byte", "kilobyte", "megabyte", "gigabyte", "terabyte"] as const;

/** A size in bytes, in the largest unit under 1024: "512 B", "1.5 MB" (Greek: "1,5 MB"). */
export function formatBytes(bytes: number, locale = currentIntlLocale()): string {
  let value = Math.max(0, bytes);
  let unit = 0;
  while (value >= 1024 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return formatNumber(
    value,
    {
      style: "unit",
      unit: BYTE_UNITS[unit],
      unitDisplay: "short",
      maximumFractionDigits: unit === 0 ? 0 : 1,
    },
    locale,
  );
}

const RELATIVE_STEPS: ReadonlyArray<[Intl.RelativeTimeFormatUnit, number]> = [
  ["second", 60],
  ["minute", 60],
  ["hour", 24],
  ["day", 7],
  ["week", 4.345],
  ["month", 12],
  ["year", Number.POSITIVE_INFINITY],
];

/** A time relative to now: "5 minutes ago", "in 2 days", "yesterday" (Greek: "πριν από 5 λεπτά", "χθες"). */
export function formatRelativeTime(
  value: Date | string | number,
  now: Date | number = Date.now(),
  locale = currentIntlLocale(),
): string {
  let delta = (toDate(value).getTime() - toDate(now).getTime()) / 1000;
  const formatter = cached(
    "relative",
    locale,
    { numeric: "auto" },
    () => new Intl.RelativeTimeFormat(locale, { numeric: "auto" }),
  );
  for (const [unit, size] of RELATIVE_STEPS) {
    if (Math.abs(delta) < size) return formatter.format(Math.round(delta), unit);
    delta /= size;
  }
  return formatter.format(Math.round(delta), "year");
}

/** A list joined the locale's way: "a, b and c" / "a, b και c". */
export function formatList(
  items: readonly string[],
  type: Intl.ListFormatType = "conjunction",
  locale = currentIntlLocale(),
): string {
  return cached("list", locale, { type }, () => new Intl.ListFormat(locale, { type })).format(
    items,
  );
}
