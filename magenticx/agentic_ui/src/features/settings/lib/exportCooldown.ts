/**
 * Wording for the data-export cooldown (plan 27).
 *
 * The window is a week by default, so the Export row has to speak in weeks and
 * dates: "One export every 10080 minutes" is unreadable, and a bare time of day
 * ("Available at 04:01") is wrong whenever that 04:01 is days away. Whole
 * sentences come from the "settings" catalogue via the caller's `t`.
 */
import type { TFunction } from "i18next";

import { formatDate, formatTime } from "@/shared/lib/i18n/format";

const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const MINUTES_PER_WEEK = 7 * MINUTES_PER_DAY;

/** The limit as a sentence, in the window's largest whole unit: "One export per week.", "One export every 3 days.". */
export function describeCooldownWindow(minutes: number, t: TFunction<"settings">): string {
  if (minutes >= MINUTES_PER_WEEK && minutes % MINUTES_PER_WEEK === 0) {
    return t("export.cooldown.week", { count: minutes / MINUTES_PER_WEEK });
  }
  if (minutes >= MINUTES_PER_DAY && minutes % MINUTES_PER_DAY === 0) {
    return t("export.cooldown.day", { count: minutes / MINUTES_PER_DAY });
  }
  if (minutes >= MINUTES_PER_HOUR && minutes % MINUTES_PER_HOUR === 0) {
    return t("export.cooldown.hour", { count: minutes / MINUTES_PER_HOUR });
  }
  return t("export.cooldown.minute", { count: minutes });
}

/** When the next export opens, as a sentence: today at a time, or the day too when it is not today. */
export function formatAvailableAt(at: Date, t: TFunction<"settings">, now: Date = new Date()): string {
  const time = formatTime(at, { hour: "2-digit", minute: "2-digit" });
  if (at.toDateString() === now.toDateString()) return t("export.againToday", { time });
  const day = formatDate(at, { weekday: "short", month: "short", day: "numeric" });
  return t("export.againOn", { day, time });
}
