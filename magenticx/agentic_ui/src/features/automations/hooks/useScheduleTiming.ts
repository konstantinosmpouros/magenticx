/**
 * The schedule panel's Timing state: the Repeats choice and its fields, the
 * cron mode behind its link, the timezone, and what they mean — the stored
 * kind, the expression or interval or moment to save, the problems to show,
 * and the live summary (`schedulePreview`). ScheduleForm owns the rest of the
 * form and calls `payloadFields()` on submit; ScheduleTimingStep renders it.
 *
 * Kept apart from the form so the mapping (simple mode → interval / cron /
 * runAt, unchanged from before) lives in one place with the state it reads.
 */
import { useMemo, useState } from "react";

import type {
  CronBuilder,
  ScheduleFormInitial,
  ScheduleIntervalUnit,
  ScheduleRepeat,
  ScheduledTaskCreatePayload,
} from "@/shared/lib/types";
import { MIN_SCHEDULE_INTERVAL_SECONDS } from "@/shared/lib/consts";
import {
  browserTimezone,
  builderFromCron,
  cronFromBuilder,
  defaultLocalDateTime,
  intervalFromSeconds,
  intervalSecondsOf,
  isValidTimeZone,
  localFromUtcIso,
  schedulePreview,
} from "@/shared/lib/schedule";
import { cronOf, isCalendarRepeat, scheduleKindOf, timingFromInitial } from "@/features/automations/lib/timing";

export type TimingErrors = Partial<Record<"interval" | "cron" | "timezone" | "runAt", string>>;

export function useScheduleTiming(init: ScheduleFormInitial | undefined, now: Date) {
  const [start] = useState(() => timingFromInitial(init));
  const [initInterval] = useState(() =>
    init?.scheduleKind === "interval"
      ? intervalFromSeconds(Number(init.scheduleSpec?.interval_seconds) || 3600)
      : null,
  );
  const [repeat, setRepeat] = useState<ScheduleRepeat>(start.repeat);
  const [cronMode, setCronMode] = useState(start.cronMode);
  const [typedCron, setTypedCron] = useState(start.cronExpr);
  const [builder, setBuilder] = useState<CronBuilder>(start.builder);
  const [intervalValue, setIntervalValue] = useState(initInterval?.value ?? 6);
  const [intervalUnit, setIntervalUnit] = useState<ScheduleIntervalUnit>(initInterval?.unit ?? "hours");
  const [timezone, setTimezone] = useState(init?.timezone ?? browserTimezone());
  const [runAtLocal, setRunAtLocal] = useState(() =>
    init?.scheduleKind === "one_off" && init.scheduleSpec?.run_at
      ? localFromUtcIso(String(init.scheduleSpec.run_at))
      : defaultLocalDateTime(),
  );

  const scheduleKind = scheduleKindOf(repeat, cronMode);
  const cronExpr = cronOf(repeat, builder, cronMode, typedCron);
  const intervalSeconds = intervalSecondsOf(intervalValue, intervalUnit);
  const runAtDate = runAtLocal ? new Date(runAtLocal) : null;
  const tzValid = isValidTimeZone(timezone.trim() || "UTC");

  const errors: TimingErrors = {};
  if (scheduleKind === "interval" && intervalSeconds < MIN_SCHEDULE_INTERVAL_SECONDS)
    errors.interval = "The minimum interval is 5 minutes.";
  if (scheduleKind === "cron") {
    if (!cronExpr.trim()) errors.cron = "Enter a cron expression.";
    if (!tzValid) errors.timezone = "Unknown timezone — pick one from the list.";
  }
  if (scheduleKind === "one_off") {
    if (!runAtLocal) errors.runAt = "Pick a date and time.";
    else if (!runAtDate || Number.isNaN(runAtDate.getTime()) || runAtDate.getTime() <= Date.now())
      errors.runAt = "Pick a future date and time.";
  }

  const runAtTime = runAtDate?.getTime() ?? null;
  const preview = useMemo(
    () =>
      schedulePreview(
        {
          kind: scheduleKind,
          intervalSeconds,
          cronExpr,
          timezone,
          runAt: runAtTime === null ? null : new Date(runAtTime),
        },
        now,
      ),
    [scheduleKind, intervalSeconds, cronExpr, timezone, runAtTime, now],
  );

  /** Show the raw cron field, starting from what the simple controls say. */
  const showCron = () => {
    if (isCalendarRepeat(repeat)) setTypedCron(cronExpr);
    setCronMode(true);
  };
  /**
   * Back to the simple controls: on the mode that writes the typed
   * expression, when one does; otherwise on the last simple choice.
   */
  const showSimple = () => {
    const read = builderFromCron(typedCron);
    if (read.preset !== "custom" && cronFromBuilder(read) === typedCron.trim()) {
      setBuilder(read);
      setRepeat(read.preset);
    }
    setCronMode(false);
  };

  /** The schedule fields of the create/update payload, exactly as before. */
  const payloadFields = (): Pick<
    ScheduledTaskCreatePayload,
    "scheduleKind" | "intervalSeconds" | "cronExpr" | "timezone" | "runAt"
  > => {
    if (scheduleKind === "interval") return { scheduleKind, intervalSeconds };
    if (scheduleKind === "cron")
      return { scheduleKind, cronExpr: cronExpr.trim(), timezone: timezone.trim() || "UTC" };
    return runAtDate ? { scheduleKind, runAt: runAtDate.toISOString() } : { scheduleKind };
  };

  return {
    repeat,
    setRepeat,
    cronMode,
    showCron,
    showSimple,
    typedCron,
    setTypedCron,
    builder,
    updateBuilder: (patch: Partial<CronBuilder>) => setBuilder((prev) => ({ ...prev, ...patch })),
    intervalValue,
    setIntervalValue,
    intervalUnit,
    setIntervalUnit,
    timezone,
    setTimezone,
    runAtLocal,
    setRunAtLocal,
    scheduleKind,
    errors,
    preview,
    payloadFields,
  };
}

/** What the Timing step reads from the hook. */
export type ScheduleTiming = ReturnType<typeof useScheduleTiming>;
