/**
 * How the canvas writes a version's date: the day in the byline ("18 Nov
 * 2026"), the day and time in the version menu, both in the interface language.
 * An unparsable timestamp is written as nothing rather than "Invalid Date".
 */
import { formatDate } from "@/shared/lib/i18n/format";

const DAY: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" };
const MOMENT: Intl.DateTimeFormatOptions = {
  day: "numeric",
  month: "short",
  hour: "2-digit",
  minute: "2-digit",
};

const format = (options: Intl.DateTimeFormatOptions, iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : formatDate(date, options);
};

/** "18 Nov 2026" (in the interface language), or "" for a bad timestamp. */
export const formatVersionDay = (iso: string): string => format(DAY, iso);

/** "18 Nov, 09:40" (in the interface language), or "" for a bad timestamp. */
export const formatVersionMoment = (iso: string): string => format(MOMENT, iso);
