/**
 * The schedule panel's Timing step body: one "Repeats" choice (Every… /
 * Daily / Weekdays / Weekly / Monthly / Once) with only the fields that
 * choice needs, a plain-language summary with the next three runs right
 * under them, the timezone as a quiet line with "Change", and a small
 * "Use a cron expression" link for anything the simple choices can't say.
 *
 * The Repeats pills are a plain `radiogroup` (shadcn's ToggleGroup / RadioGroup
 * packages are not dependencies here); the chosen pill is marked in place by
 * SelectedIndicator, which fades and never slides.
 */
import * as React from "react";
import { CircleAlert } from "lucide-react";

import type { ScheduleIntervalUnit } from "@/shared/lib/types";
import { INTERVAL_UNITS } from "@/shared/lib/consts";
import { timeZoneOptions, toLocalInput } from "@/shared/lib/schedule";
import { cn } from "@/shared/lib/utils";
import { DatePicker } from "@/shared/ui/date-picker";
import { NumberField } from "@/shared/ui/number-field";
import { Segmented } from "@/shared/ui/segmented";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { TimePicker } from "@/shared/ui/time-picker";
import type { ScheduleTiming } from "@/features/automations/hooks/useScheduleTiming";
import {
  DEFAULT_CRON,
  REPEAT_OPTIONS,
  WEEK_DAYS,
  formatRunDay,
} from "@/features/automations/lib/timing";

const FIELD =
  "w-full rounded-xl border border-border bg-background px-3 py-2 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/80 focus-visible:border-primary/60 focus-visible:ring-4 focus-visible:ring-primary/15 aria-[invalid=true]:border-destructive aria-[invalid=true]:focus-visible:ring-destructive/15 [@media(pointer:coarse)]:min-h-11";

const LINK =
  "rounded-md px-1 text-xs font-medium text-primary transition-colors focus-ring supports-[hover:hover]:hover:underline [@media(pointer:coarse)]:min-h-11";

/** A labelled control with its error under it. */
function Labelled({
  label,
  htmlFor,
  error,
  className,
  children,
}: {
  label: string;
  htmlFor?: string;
  error?: string;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <label htmlFor={htmlFor} className="block text-[12.5px] text-muted-foreground">
        {label}
      </label>
      {children}
      {error ? (
        <p className="flex items-center gap-1 text-xs text-destructive" role="alert">
          <CircleAlert className="h-3 w-3 flex-shrink-0" aria-hidden />
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function ScheduleTimingStep({
  timing,
  shown,
  now,
}: {
  timing: ScheduleTiming;
  /** The problems to show (after a submit attempt); empty before it. */
  shown: ScheduleTiming["errors"];
  now: Date;
}) {
  const { builder, repeat, cronMode, preview } = timing;
  const [tzOpen, setTzOpen] = React.useState(false);
  const zones = React.useMemo(() => timeZoneOptions(timing.timezone), [timing.timezone]);
  const [runDate, runTime] = [timing.runAtLocal.slice(0, 10), timing.runAtLocal.slice(11, 16)];
  const usesTimezone = timing.scheduleKind === "cron";

  const timeField = (
    <Labelled label="At" htmlFor="task-cron-time" className="w-32">
      <TimePicker
        id="task-cron-time"
        value={builder.time}
        onChange={(time) => timing.updateBuilder({ time })}
      />
    </Labelled>
  );

  return (
    <div data-tour="schedule-timing" className="space-y-3">
      {cronMode ? (
        <Labelled label="Cron expression" htmlFor="task-cron" error={shown.cron}>
          <input
            id="task-cron"
            aria-invalid={Boolean(shown.cron)}
            value={timing.typedCron}
            onChange={(e) => timing.setTypedCron(e.target.value)}
            placeholder={DEFAULT_CRON}
            spellCheck={false}
            className={cn(FIELD, "font-mono text-[13px]")}
          />
        </Labelled>
      ) : (
        <>
          <div role="radiogroup" aria-label="Repeats" className="flex flex-wrap gap-1.5">
            {REPEAT_OPTIONS.map((option) => {
              const on = repeat === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  onClick={() => timing.setRepeat(option.id)}
                  className={cn(
                    "relative rounded-full border px-3 py-1.5 text-[13px] font-medium transition-colors duration-150 focus-ring [@media(pointer:coarse)]:min-h-11",
                    on
                      ? "border-primary/50 text-foreground"
                      : "border-border text-muted-foreground supports-[hover:hover]:hover:bg-[hsl(var(--hover-surface))] supports-[hover:hover]:hover:text-foreground",
                  )}
                >
                  {on ? <SelectedIndicator className="absolute inset-0 rounded-full bg-primary/10" /> : null}
                  <span className="relative">{option.label}</span>
                </button>
              );
            })}
          </div>

          {repeat === "every" ? (
            <div className="flex flex-wrap items-end gap-2">
              <Labelled label="Every" htmlFor="task-interval" className="w-32">
                <NumberField
                  id="task-interval"
                  min={1}
                  aria-label="Interval amount"
                  aria-invalid={Boolean(shown.interval)}
                  value={String(timing.intervalValue)}
                  onChange={(text) => timing.setIntervalValue(Math.max(1, Number(text) || 1))}
                  decrementLabel="Decrease the interval"
                  incrementLabel="Increase the interval"
                />
              </Labelled>
              <div className="min-w-[12rem] flex-1 pb-px">
                <Segmented<ScheduleIntervalUnit>
                  size="sm"
                  ariaLabel="Interval unit"
                  value={timing.intervalUnit}
                  options={INTERVAL_UNITS.map((u) => ({ id: u.id, label: u.label }))}
                  onChange={timing.setIntervalUnit}
                />
              </div>
            </div>
          ) : repeat === "once" ? (
            <div className="flex flex-wrap items-start gap-2">
              <Labelled label="Date" htmlFor="task-run-date" className="w-48">
                <DatePicker
                  id="task-run-date"
                  invalid={Boolean(shown.runAt)}
                  min={toLocalInput(now).slice(0, 10)}
                  value={runDate}
                  onChange={(date) => timing.setRunAtLocal(`${date}T${runTime || "09:00"}`)}
                />
              </Labelled>
              <Labelled label="Time" htmlFor="task-run-time" className="w-32">
                <TimePicker
                  id="task-run-time"
                  value={runTime}
                  onChange={(time) => runDate && timing.setRunAtLocal(`${runDate}T${time}`)}
                />
              </Labelled>
            </div>
          ) : (
            <div className="flex flex-wrap items-end gap-2">
              {repeat === "weekly" ? (
                <div className="w-full space-y-1.5">
                  <span className="block text-[12.5px] text-muted-foreground">On</span>
                  <div className="flex flex-wrap gap-1" role="group" aria-label="Days of the week">
                    {WEEK_DAYS.map((day) => {
                      const on = builder.weekdays.includes(day.value);
                      return (
                        <button
                          key={day.value}
                          type="button"
                          aria-pressed={on}
                          aria-label={day.label}
                          onClick={() => {
                            const next = on
                              ? builder.weekdays.filter((v) => v !== day.value)
                              : [...builder.weekdays, day.value];
                            // At least one day: the last one can't be turned off.
                            if (next.length) timing.updateBuilder({ weekdays: next });
                          }}
                          className={cn(
                            "relative h-9 min-w-[2.75rem] rounded-full px-2.5 text-xs font-semibold transition-colors duration-150 focus-ring [@media(pointer:coarse)]:min-h-11",
                            on
                              ? "text-primary-foreground"
                              : "bg-muted text-muted-foreground supports-[hover:hover]:hover:text-foreground",
                          )}
                        >
                          {on ? <SelectedIndicator className="absolute inset-0 rounded-full bg-primary" /> : null}
                          <span className="relative">{day.short}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ) : null}
              {repeat === "monthly" ? (
                <Labelled label="Day of the month" htmlFor="task-cron-mday" className="w-36">
                  <NumberField
                    id="task-cron-mday"
                    min={1}
                    max={31}
                    value={String(builder.monthDay)}
                    onChange={(text) => timing.updateBuilder({ monthDay: Math.min(31, Math.max(1, Number(text) || 1)) })}
                    decrementLabel="Earlier day of the month"
                    incrementLabel="Later day of the month"
                  />
                </Labelled>
              ) : null}
              {timeField}
            </div>
          )}
          {shown.interval ? <ErrorLine text={shown.interval} /> : null}
          {shown.runAt ? <ErrorLine text={shown.runAt} /> : null}
        </>
      )}

      {/* The schedule in words, then its next runs. */}
      <div aria-live="polite" data-testid="schedule-summary" className="space-y-0.5">
        <p className="text-[13px] font-medium text-foreground">{preview.summary}</p>
        {preview.runs.length ? (
          <p className="text-xs text-muted-foreground">
            Next: {preview.runs.map((run) => formatRunDay(run, now)).join(" · ")}
          </p>
        ) : preview.note ? (
          <p className="text-xs text-muted-foreground">{preview.note}</p>
        ) : null}
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
        {usesTimezone ? (
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            Times in {timing.timezone || "UTC"}
            {tzOpen ? null : (
              <button type="button" onClick={() => setTzOpen(true)} className={LINK}>
                Change
              </button>
            )}
          </p>
        ) : (
          <span />
        )}
        <button
          type="button"
          onClick={cronMode ? timing.showSimple : timing.showCron}
          className={cn(LINK, "text-muted-foreground supports-[hover:hover]:hover:text-foreground")}
        >
          {cronMode ? "Back to simple" : "Use a cron expression"}
        </button>
      </div>

      {usesTimezone && (tzOpen || shown.timezone) ? (
        <Labelled label="Timezone" htmlFor="task-tz" error={shown.timezone}>
          <Select value={timing.timezone} onValueChange={timing.setTimezone}>
            <SelectTrigger
              id="task-tz"
              aria-label="Timezone"
              aria-invalid={Boolean(shown.timezone)}
              className="h-10 rounded-xl border-border bg-background px-3 focus:ring-0 focus-visible:ring-4 focus-visible:ring-primary/15 focus-visible:ring-offset-0 aria-[invalid=true]:border-destructive"
            >
              <SelectValue placeholder="Choose a timezone" />
            </SelectTrigger>
            <SelectContent className="z-[93] max-h-72 rounded-xl border border-border/60 bg-popover shadow-lg">
              {zones.map((zone) => (
                <SelectItem key={zone} value={zone} className="rounded-lg">
                  {zone}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Labelled>
      ) : null}
    </div>
  );
}

function ErrorLine({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-1 text-xs text-destructive" role="alert">
      <CircleAlert className="h-3 w-3 flex-shrink-0" aria-hidden />
      {text}
    </p>
  );
}
