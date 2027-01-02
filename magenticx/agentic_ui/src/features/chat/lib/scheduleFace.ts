/**
 * What a schedule's card says in large and around it: one time of the day, or
 * how often it runs, with the rest in words; the day of its next run; and how
 * long until then, with the moment those words stop being true. Never a cron
 * expression. Pure.
 */
import { foreignTimezone } from "@/features/automations/lib/schedule";
import { dayOf, daysFrom } from "@/features/automations/lib/rows";
import { i18n } from "@/shared/lib/i18n";
import { formatNumber } from "@/shared/lib/i18n/format";
import {
  clock,
  cronHeadline,
  formatRelative,
  isValidTimeZone,
  nextCronRuns,
  parseMaybeUtc,
  tzParts,
} from "@/shared/lib/schedule";
import type { ScheduleShape } from "@/shared/lib/types";

import { inZone, scheduleWords } from "./scheduleTools";

const MINUTE = 60_000;
const DAY_MINUTES = 1440;

/** `large`: "08:00", "15 min"; `words`: what it leaves out ("Every weekday"). */
export type ScheduleFace = { large: string; words: string };

const localClock = (at: Date): string => clock(at.getHours(), at.getMinutes());

/** "15 min", "6 h", "2 days". */
function span(minutes: number): string {
  if (minutes % DAY_MINUTES === 0)
    return formatNumber(minutes / DAY_MINUTES, { style: "unit", unit: "day", unitDisplay: "long" });
  const hours = Math.floor(minutes / 60);
  if (!hours) return i18n.t("common:schedule.relative.minutes", { count: minutes });
  return minutes % 60
    ? i18n.t("common:schedule.relative.hoursMinutes", { hours, minutes: minutes % 60 })
    : i18n.t("common:schedule.relative.hours", { hours });
}

const everySpan = (minutes: number): ScheduleFace => ({
  large: span(minutes),
  words: i18n.t(minutes < DAY_MINUTES ? "chat:scheduleCard.againAllDay" : "chat:scheduleCard.again"),
});

/**
 * A cron expression's. One with several times, or with days no short words say,
 * shows its next time (`next`: the one the server gave), on the clock its words
 * are read on, and all of it under that.
 */
function cronFace(schedule: ScheduleShape, next: Date | null, now: Date): ScheduleFace {
  const expr = String(schedule.scheduleSpec?.cron_expr ?? "");
  const headline = cronHeadline(expr);
  const zone = schedule.timezone || "UTC";
  if (headline && "time" in headline) {
    const elsewhere = foreignTimezone({ scheduleKind: "cron", timezone: zone });
    return { large: headline.time, words: inZone(headline.days, elsewhere) };
  }
  const words = scheduleWords(schedule);
  if (headline) return headline.at ? { large: span(headline.minutes), words } : everySpan(headline.minutes);
  const at = next ?? nextCronRuns(expr, zone, 1, now).at(0);
  if (!at || !isValidTimeZone(zone)) return { large: words, words: "" };
  const { hour, minute } = tzParts(at, zone);
  return { large: clock(hour, minute), words };
}

export function scheduleFace(schedule: ScheduleShape, next: Date | null, now: Date): ScheduleFace {
  if (schedule.scheduleKind === "cron") return cronFace(schedule, next, now);
  if (schedule.scheduleKind === "interval") {
    return everySpan(Math.max(1, Math.round(Number(schedule.scheduleSpec?.interval_seconds ?? 0) / 60)));
  }
  const at = schedule.scheduleSpec?.run_at;
  const once = i18n.t("common:schedule.once");
  return at ? { large: localClock(parseMaybeUtc(String(at))), words: once } : { large: once, words: "" };
}

const lowerFirst = (text: string) => text.charAt(0).toLocaleLowerCase() + text.slice(1);

/** The words of a time that is asked for, with the one it takes the place of ("Every weekday, was 08:00"). */
export function changedWords(asked: ScheduleFace, held: ScheduleFace): string {
  // The days of the one before only where they are others.
  const before = [
    asked.large === held.large ? "" : held.large,
    asked.words === held.words ? "" : lowerFirst(held.words),
  ].filter(Boolean);
  if (!before.length) return asked.words;
  return i18n.t("chat:scheduleCard.was", { words: asked.words, before: before.join(" ") });
}

/** When a schedule that is only asked for would first run; null for an interval, which counts from the yes. */
export function firstRun(schedule: ScheduleShape, now: Date): Date | null {
  if (schedule.scheduleKind === "cron") {
    return nextCronRuns(String(schedule.scheduleSpec?.cron_expr ?? ""), schedule.timezone || "UTC", 1, now).at(0) ?? null;
  }
  const at = schedule.scheduleSpec?.run_at;
  const once = at ? parseMaybeUtc(String(at)) : null;
  return once && once > now ? once : null;
}

/** The day of a run ("Today", "Mon 4 Jan"), with its time here unless `large` is that already. */
export function runDay(run: Date, large: string, now: Date): string {
  const time = localClock(run);
  const today = daysFrom(now, run) === 0;
  if (time === large) return today ? i18n.t("chat:scheduleCard.today") : dayOf(run, now);
  return today
    ? i18n.t("automations:schedule.today", { time })
    : i18n.t("automations:schedule.onDay", { day: dayOf(run, now), time });
}

/** `changesAt` (ms): when the words stop being true; null when only another run changes them. */
type Until = { words: string; changesAt: number | null };

export const nextMidnight = (now: Date): number =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime();

/** How long until a run: by the clock on its day, else in days of the calendar. */
export function untilRun(run: Date, now: Date): Until {
  const at = run.getTime();
  const left = at - now.getTime();
  if (left <= 0) return { words: i18n.t("chat:scheduleCard.due"), changesAt: null };
  const minutes = Math.round(left / MINUTE);
  const days = daysFrom(now, run);
  if (minutes < 60 || days === 0) {
    // `formatRelative` rounds to the minute, and from ten hours on says the hours alone.
    const shown = minutes < 600 ? minutes : minutes - (minutes % 60);
    return {
      words: formatRelative(run, now),
      changesAt: minutes < 1 ? at : at - (shown - 0.5) * MINUTE + 1,
    };
  }
  return {
    words:
      days === 1
        ? i18n.t("chat:scheduleCard.tomorrow")
        : i18n.t("common:schedule.relative.in", { span: i18n.t("common:schedule.relative.days", { count: days }) }),
    changesAt: Math.min(nextMidnight(now), at - 59.5 * MINUTE + 1),
  };
}
