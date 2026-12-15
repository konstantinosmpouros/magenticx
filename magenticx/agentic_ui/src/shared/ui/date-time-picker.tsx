/**
 * DateTimePicker: the app's date-and-time field, in place of the browser's
 * native `<input type="datetime-local">`: the DatePicker and the TimePicker
 * side by side (wrapping onto two lines when narrow).
 *
 * The value in and out is the native input's `"YYYY-MM-DDTHH:MM"` string, so
 * payloads do not change. A value is always written whole: picking a date
 * before any time fills in `DEFAULT_PICKER_TIME`, and picking a time before
 * any date takes the first allowed day (`min`'s date, else today). `min` (same
 * format) disables the days before it; a time earlier on that first day is
 * left to the form's own check, exactly as the native input left it.
 */
import { useTranslation } from "react-i18next";

import { DEFAULT_PICKER_TIME } from "@/shared/lib/consts";
import type { PickerSurface } from "@/shared/lib/types";
import { cn, joinDateTimeValue, splitDateTimeValue, toDateValue } from "@/shared/lib/utils";
import { DatePicker } from "@/shared/ui/date-picker";
import { TimePicker } from "@/shared/ui/time-picker";

export type DateTimePickerProps = {
  /** The date trigger's id (a `<label htmlFor>` points at it); the time trigger gets `${id}-time`. */
  id?: string;
  /** `"YYYY-MM-DDTHH:MM"`, or `""` for none. */
  value: string;
  /** Called with the whole new value as `"YYYY-MM-DDTHH:MM"`. */
  onChange: (value: string) => void;
  /** The earliest moment (`"YYYY-MM-DDTHH:MM"`); its date is the first day that can be picked. */
  min?: string;
  /** What the field is ("Run at"): the two triggers are named "<label>, date" and "<label>, time". */
  label?: string;
  disabled?: boolean;
  invalid?: boolean;
  "aria-describedby"?: string;
  className?: string;
  /** The host's palette for the popover (a host not painted with the app tokens); omitted, the app tokens apply. */
  surface?: Partial<PickerSurface>;
};

export function DateTimePicker({
  id,
  value,
  onChange,
  min,
  label,
  disabled,
  invalid,
  "aria-describedby": describedBy,
  className,
  surface,
}: DateTimePickerProps) {
  const { t } = useTranslation("common");
  const { date, time } = splitDateTimeValue(value);
  const firstDay = min ? splitDateTimeValue(min).date : "";

  return (
    <div className={cn("flex flex-wrap items-center gap-2", className)}>
      <DatePicker
        id={id}
        value={date}
        min={firstDay || undefined}
        onChange={(nextDate) => onChange(joinDateTimeValue(nextDate, time || DEFAULT_PICKER_TIME))}
        disabled={disabled}
        invalid={invalid}
        aria-label={label ? t("dateTime.labelDate", { label }) : t("dateTime.date")}
        surface={surface}
        aria-describedby={describedBy}
        className="w-auto min-w-[11.5rem] flex-1"
      />
      <TimePicker
        id={id ? `${id}-time` : undefined}
        value={time}
        onChange={(nextTime) => onChange(joinDateTimeValue(date || firstDay || toDateValue(new Date()), nextTime))}
        disabled={disabled}
        invalid={invalid}
        aria-label={label ? t("dateTime.labelTime", { label }) : t("dateTime.time")}
        surface={surface}
        aria-describedby={describedBy}
        className="w-[7.5rem] shrink-0"
      />
    </div>
  );
}
