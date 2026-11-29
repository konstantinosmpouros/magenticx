/**
 * The schedule panel's Timing step, as data: the "Repeats" options, how a
 * stored schedule opens in them, and how they map back onto the stored kinds
 * (interval / cron / one-off). Pure: no React.
 *
 * Why this exists: the panel used to stack three layers (kind → cron preset →
 * a raw cron field shown by default). The simple choices now cover what
 * people set, and cron is behind a link. The mapping keeps every payload as
 * it was: Daily → `M H * * *`, Weekdays → `M H * * 1-5`, Weekly →
 * `M H * * d,d`, Monthly → `M H D * *` — and an existing schedule only opens
 * in a simple mode when that mode writes back the very expression it has, so
 * opening and saving it unchanged sends the same payload.
 */
import type {
  CronBuilder,
  ScheduleFormInitial,
  ScheduleKind,
  ScheduleRepeat,
} from "@/shared/lib/types";
import { builderFromCron, clock, cronFromBuilder, formatRunTime } from "@/shared/lib/schedule";

/** The Repeats pills, in display order. Cron is not one of them (it is behind a link). */
export const REPEAT_OPTIONS: { id: ScheduleRepeat; label: string }[] = [
  { id: "every", label: "Every…" },
  { id: "daily", label: "Daily" },
  { id: "weekdays", label: "Weekdays" },
  { id: "weekly", label: "Weekly" },
  { id: "monthly", label: "Monthly" },
  { id: "once", label: "Once" },
];

/** Monday-first, as people read a week; values are cron's (0 = Sunday). */
export const WEEK_DAYS = [
  { value: 1, short: "Mon", label: "Monday" },
  { value: 2, short: "Tue", label: "Tuesday" },
  { value: 3, short: "Wed", label: "Wednesday" },
  { value: 4, short: "Thu", label: "Thursday" },
  { value: 5, short: "Fri", label: "Friday" },
  { value: 6, short: "Sat", label: "Saturday" },
  { value: 0, short: "Sun", label: "Sunday" },
] as const;

/** The expression cron mode starts from when nothing better is known. */
export const DEFAULT_CRON = "0 8 * * 1-5";

/** Where the Timing step opens. */
export type TimingStart = {
  repeat: ScheduleRepeat;
  /** True: the raw cron field shows instead of the simple controls. */
  cronMode: boolean;
  cronExpr: string;
  builder: CronBuilder;
};

const CALENDAR: ReadonlySet<ScheduleRepeat> = new Set(["daily", "weekdays", "weekly", "monthly"]);

/** A Repeats choice that is written as a cron expression. */
export const isCalendarRepeat = (repeat: ScheduleRepeat): repeat is "daily" | "weekdays" | "weekly" | "monthly" =>
  CALENDAR.has(repeat);

/**
 * How a stored (or template, or new) schedule opens: an interval in Every…,
 * a one-off in Once, a cron in the simple mode that writes it back exactly —
 * or, when none does, straight in cron mode with the expression untouched.
 */
export function timingFromInitial(init?: ScheduleFormInitial): TimingStart {
  const fallback = builderFromCron(DEFAULT_CRON);
  if (init?.scheduleKind === "one_off")
    return { repeat: "once", cronMode: false, cronExpr: DEFAULT_CRON, builder: fallback };
  if (init?.scheduleKind !== "cron")
    return { repeat: "every", cronMode: false, cronExpr: DEFAULT_CRON, builder: fallback };
  const expr = String(init.scheduleSpec?.cron_expr ?? DEFAULT_CRON);
  const builder = builderFromCron(expr);
  const simple = builder.preset !== "custom" && cronFromBuilder(builder) === expr.trim();
  return {
    repeat: builder.preset === "custom" ? "daily" : builder.preset,
    cronMode: !simple,
    cronExpr: expr,
    builder,
  };
}

/** The stored kind a Repeats choice (or cron mode) saves as. */
export function scheduleKindOf(repeat: ScheduleRepeat, cronMode: boolean): ScheduleKind {
  if (cronMode) return "cron";
  if (repeat === "every") return "interval";
  if (repeat === "once") return "one_off";
  return "cron";
}

/** The cron expression saved: the typed one in cron mode, else the simple mode's. */
export function cronOf(
  repeat: ScheduleRepeat,
  builder: CronBuilder,
  cronMode: boolean,
  typed: string,
): string {
  if (cronMode || !isCalendarRepeat(repeat)) return typed;
  return cronFromBuilder({ ...builder, preset: repeat }) ?? typed;
}

/**
 * A next run as briefly as it reads for the summary line: "Mon 08:00" within
 * the coming week, else "Oct 24, 08:00".
 */
export function formatRunDay(date: Date, now: Date): string {
  const days = (date.getTime() - now.getTime()) / 86400000;
  if (days >= 0 && days < 6.5) {
    const weekday = date.toLocaleDateString("en-US", { weekday: "short" });
    return `${weekday} ${clock(date.getHours(), date.getMinutes())}`;
  }
  return formatRunTime(date, now);
}
