/**
 * DatePicker: the app's date field, in place of the browser's native
 * `<input type="date">`. A trigger like our `Input` with a calendar icon and
 * the day in words ("Mon, Dec 1, 2026") opens the shared Calendar in a
 * popover; picking a day writes it and closes.
 *
 * The value in and out is the native input's `"YYYY-MM-DD"` string, so a
 * form's payload does not change. `min` / `max` (same format) disable the days
 * outside them and stop the month navigation there, as the native input's
 * attributes did.
 *
 * The popover is modal: inside a modal dialog the dialog's scroll lock would
 * otherwise swallow wheel scrolling over a popover portalled outside it, and
 * the calendar takes focus while open anyway.
 */
import * as React from "react";
import { CalendarDays } from "lucide-react";
import type { Matcher } from "react-day-picker";
import { useTranslation } from "react-i18next";

import type { PickerSurface } from "@/shared/lib/types";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { parseDateValue, toDateValue } from "@/shared/lib/utils";
import { Calendar } from "@/shared/ui/calendar";
import { Popover, PopoverTrigger } from "@/shared/ui/popover";
import { PickerContent, PickerTrigger } from "@/shared/ui/picker-trigger";

export type DatePickerProps = {
  id?: string;
  /** `"YYYY-MM-DD"`, or `""` for none. */
  value: string;
  /** Called with the picked day as `"YYYY-MM-DD"`. */
  onChange: (value: string) => void;
  /** The first day that can be picked (`"YYYY-MM-DD"`). */
  min?: string;
  /** The last day that can be picked (`"YYYY-MM-DD"`). */
  max?: string;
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

export function DatePicker({
  id,
  value,
  onChange,
  min,
  max,
  disabled,
  invalid,
  placeholder: placeholderProp,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
  className,
  surface,
}: DatePickerProps) {
  const { t } = useTranslation("common");
  const placeholder = placeholderProp ?? t("datePicker.placeholder");
  const format = useFormatters();
  const [open, setOpen] = React.useState(false);
  const selected = parseDateValue(value);
  const first = parseDateValue(min);
  const last = parseDateValue(max);
  const blocked: Matcher[] = [];
  if (first) blocked.push({ before: first });
  if (last) blocked.push({ after: last });

  return (
    <Popover open={open} onOpenChange={setOpen} modal>
      <PopoverTrigger asChild>
        <PickerTrigger
          id={id}
          icon={CalendarDays}
          display={
            selected
              ? format.date(selected, { weekday: "short", month: "short", day: "numeric", year: "numeric" })
              : ""
          }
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
        // The calendar focuses the picked day (or today) itself.
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <Calendar
          mode="single"
          required
          autoFocus
          selected={selected}
          defaultMonth={selected ?? first}
          startMonth={first}
          endMonth={last}
          disabled={blocked}
          onSelect={(day: Date) => {
            onChange(toDateValue(day));
            setOpen(false);
          }}
        />
      </PickerContent>
    </Popover>
  );
}
