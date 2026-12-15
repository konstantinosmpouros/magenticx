/**
 * TimePicker: the app's 24-hour time field, in place of the browser's native
 * `<input type="time">`. A trigger like our `Input` with a clock icon and the
 * time ("08:00") opens a popover with a small "Type a time" field over two
 * scrollable columns, hours 00–23 and minutes in 5-minute steps (plus the
 * current minute when it is off the step).
 *
 * Composed here from our Popover + ScrollArea rather than taken ready-made:
 * the ready-made shadcn-ecosystem pickers either only edit typed segments
 * (OpenStatus' time-picker) or bring a second headless library and its own
 * layer stack beside Radix (Dice UI's, on Base UI), which would fight the
 * dialogs it opens in. Neither offers the hour / minute columns.
 *
 * Behaviour: picking an hour writes it at once (keeping the minute, or :00)
 * and stays open; picking a minute writes it and closes. Each column is a
 * labelled `listbox` (active option via `aria-activedescendant`): ↑ / ↓ /
 * Home / End move, Enter or Space picks, ← / → switch columns, Escape closes
 * (Radix). The selected values scroll into view when it opens. The typed
 * field takes "HH:MM" (also "8:05", "0805") and applies on Enter; anything
 * else is flagged and not written.
 *
 * The value in and out is the native input's `"HH:MM"` string, so payloads do
 * not change. The popover is modal for the same reason as the date picker's.
 */
import * as React from "react";
import { CircleAlert, Clock } from "lucide-react";
import { useTranslation } from "react-i18next";

import { TIME_PICKER_HOURS } from "@/shared/lib/consts";
import type { PickerSurface, TimeParts } from "@/shared/lib/types";
import { cn, keepInView, minuteOptions, normalizeTypedTime, parseTimeValue, timeValue, twoDigits } from "@/shared/lib/utils";
import { Popover, PopoverTrigger } from "@/shared/ui/popover";
import { PickerContent, PickerTrigger } from "@/shared/ui/picker-trigger";
import { ScrollArea } from "@/shared/ui/scroll-area";

export type TimePickerProps = {
  id?: string;
  /** `"HH:MM"` (24-hour), or `""` for none. */
  value: string;
  /** Called with the new time as `"HH:MM"`. */
  onChange: (value: string) => void;
  disabled?: boolean;
  invalid?: boolean;
  placeholder?: string;
  "aria-label"?: string;
  "aria-describedby"?: string;
  /** The trigger's classes (width, a dark surface's colours). */
  className?: string;
  /** The host's palette for the popover (a host not painted with the app tokens); omitted, the app tokens apply. */
  surface?: Partial<PickerSurface>;
};

export function TimePicker({
  id,
  value,
  onChange,
  disabled,
  invalid,
  placeholder = "--:--",
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
  className,
  surface,
}: TimePickerProps) {
  const [open, setOpen] = React.useState(false);
  const parts = parseTimeValue(value);

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <PickerTrigger
          id={id}
          icon={Clock}
          display={parts ? timeValue(parts.hour, parts.minute) : ""}
          placeholder={placeholder}
          disabled={disabled}
          invalid={invalid}
          aria-label={ariaLabel}
          aria-describedby={describedBy}
          className={className}
        />
      </PopoverTrigger>
      <PickerContent
        surface={surface}
        // The hour column takes focus itself, so the arrow keys work at once.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <TimePanel parts={parts} onPick={onChange} onDone={() => setOpen(false)} />
      </PickerContent>
    </Popover>
  );
}

/** The popover body. Mounted only while open, so each opening starts fresh. */
function TimePanel({
  parts,
  onPick,
  onDone,
}: {
  parts: TimeParts | null;
  onPick: (value: string) => void;
  onDone: () => void;
}) {
  const { t } = useTranslation("common");
  const hoursRef = React.useRef<HTMLDivElement>(null);
  const minutesRef = React.useRef<HTMLDivElement>(null);
  const minutes = React.useMemo(() => minuteOptions(parts?.minute), [parts?.minute]);

  React.useEffect(() => {
    hoursRef.current?.focus();
  }, []);

  const pickHour = (hour: number) => onPick(timeValue(hour, parts?.minute ?? 0));
  const pickMinute = (minute: number) => {
    onPick(timeValue(parts?.hour ?? 0, minute));
    onDone();
  };

  return (
    <div className="w-[13.5rem] space-y-2 p-2" data-testid="time-picker-panel">
      <TypedTime
        parts={parts}
        onApply={(next) => {
          onPick(next);
          onDone();
        }}
      />
      <div className="grid grid-cols-2 gap-1.5">
        <TimeColumn
          ref={hoursRef}
          label={t("timePicker.hour")}
          options={TIME_PICKER_HOURS}
          selected={parts?.hour ?? null}
          onPick={pickHour}
          onEnter={(hour) => {
            pickHour(hour);
            minutesRef.current?.focus();
          }}
          onNext={() => minutesRef.current?.focus()}
        />
        <TimeColumn
          ref={minutesRef}
          label={t("timePicker.minute")}
          options={minutes}
          selected={parts?.minute ?? null}
          onPick={pickMinute}
          onEnter={pickMinute}
          onPrevious={() => hoursRef.current?.focus()}
        />
      </div>
    </div>
  );
}

/** "Type a time": a typed "HH:MM", checked and applied on Enter. */
function TypedTime({ parts, onApply }: { parts: TimeParts | null; onApply: (value: string) => void }) {
  const { t } = useTranslation("common");
  const inputId = React.useId();
  const errorId = React.useId();
  const shown = parts ? timeValue(parts.hour, parts.minute) : "";
  const [text, setText] = React.useState(shown);
  const [wrong, setWrong] = React.useState(false);

  // A pick in the columns rewrites the field.
  React.useEffect(() => {
    setText(shown);
    setWrong(false);
  }, [shown]);

  const apply = () => {
    const next = normalizeTypedTime(text);
    setWrong(!next);
    if (next) onApply(next);
  };

  return (
    <div className="space-y-1">
      <label htmlFor={inputId} className="block px-1 text-[11px] font-semibold uppercase tracking-wide text-picker-muted">
        {t("timePicker.typeTime")}
      </label>
      <input
        id={inputId}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
          setWrong(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          apply();
        }}
        placeholder={t("timePicker.format")}
        inputMode="numeric"
        autoComplete="off"
        spellCheck={false}
        maxLength={5}
        aria-invalid={wrong || undefined}
        aria-describedby={wrong ? errorId : undefined}
        className="h-9 w-full rounded-lg border border-picker-border bg-transparent px-2.5 text-sm tabular-nums text-picker-foreground placeholder:text-picker-muted/80 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-picker-ring/60 aria-[invalid=true]:border-destructive [@media(pointer:coarse)]:min-h-11"
      />
      {wrong ? (
        <p id={errorId} role="alert" className="flex items-center gap-1 px-1 text-[11px] text-destructive">
          <CircleAlert className="h-3 w-3 shrink-0" aria-hidden />
          {t("timePicker.invalid")}
        </p>
      ) : null}
    </div>
  );
}

type TimeColumnProps = {
  label: string;
  options: readonly number[];
  selected: number | null;
  /** A click on an option. */
  onPick: (value: number) => void;
  /** Enter or Space on the active option. */
  onEnter: (value: number) => void;
  /** → : the next column. */
  onNext?: () => void;
  /** ← : the previous column. */
  onPrevious?: () => void;
};

/** One labelled column of two-digit options, a `listbox` driven by the keyboard. */
const TimeColumn = React.forwardRef<HTMLDivElement, TimeColumnProps>(function TimeColumn(
  { label, options, selected, onPick, onEnter, onNext, onPrevious },
  ref,
) {
  const labelId = React.useId();
  const optionId = React.useId();
  const viewportRef = React.useRef<HTMLDivElement>(null);
  const optionRefs = React.useRef<Array<HTMLDivElement | null>>([]);
  const [active, setActive] = React.useState(() => Math.max(0, options.indexOf(selected ?? -1)));
  const [focused, setFocused] = React.useState(false);
  const opened = React.useRef(false);

  // The active option follows the value when it changes (a pick, a typed time).
  React.useEffect(() => {
    const at = options.indexOf(selected ?? -1);
    if (at >= 0) setActive(at);
  }, [options, selected]);

  // On open the picked value is centred; after that the active one is kept in view.
  React.useEffect(() => {
    const viewport = viewportRef.current;
    const option = optionRefs.current[active];
    if (viewport && option) keepInView(viewport, option, opened.current ? "nearest" : "center");
    opened.current = true;
  }, [active]);

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const move: Record<string, number | undefined> = {
      ArrowDown: Math.min(options.length - 1, active + 1),
      ArrowUp: Math.max(0, active - 1),
      Home: 0,
      End: options.length - 1,
    };
    if (move[event.key] !== undefined) {
      event.preventDefault();
      setActive(move[event.key] as number);
    } else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      onEnter(options[active]);
    } else if (event.key === "ArrowRight" && onNext) {
      event.preventDefault();
      onNext();
    } else if (event.key === "ArrowLeft" && onPrevious) {
      event.preventDefault();
      onPrevious();
    }
  };

  return (
    <div className="min-w-0">
      <div id={labelId} className="px-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-picker-muted">
        {label}
      </div>
      <ScrollArea viewportRef={viewportRef} className="h-52 rounded-lg border border-picker-border/60">
        <div
          ref={ref}
          role="listbox"
          tabIndex={0}
          aria-labelledby={labelId}
          aria-activedescendant={`${optionId}-${active}`}
          onKeyDown={onKeyDown}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          className="space-y-0.5 rounded-lg p-1 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-picker-ring/60"
        >
          {options.map((option, index) => {
            const isSelected = option === selected;
            return (
              <div
                key={option}
                id={`${optionId}-${index}`}
                ref={(node) => {
                  optionRefs.current[index] = node;
                }}
                role="option"
                aria-selected={isSelected}
                data-active={(focused && index === active) || undefined}
                onClick={() => {
                  setActive(index);
                  onPick(option);
                }}
                className={cn(
                  "flex h-9 cursor-pointer select-none items-center justify-center rounded-lg text-sm tabular-nums text-picker-foreground transition-colors duration-150 [@media(pointer:coarse)]:min-h-11",
                  "[@media(hover:hover)]:hover:bg-picker-hover",
                  "data-[active]:bg-picker-hover-strong",
                  isSelected &&
                    "bg-picker-accent/10 font-semibold text-picker-accent [@media(hover:hover)]:hover:bg-picker-accent/15 data-[active]:bg-picker-accent/15 data-[active]:ring-1 data-[active]:ring-inset data-[active]:ring-picker-accent/50",
                )}
              >
                {twoDigits(option)}
              </div>
            );
          })}
        </div>
      </ScrollArea>
    </div>
  );
});
