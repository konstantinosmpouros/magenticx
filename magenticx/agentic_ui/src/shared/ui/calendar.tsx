/**
 * The month calendar: shadcn/ui's Calendar (`npx shadcn@latest add calendar`,
 * built on react-day-picker), brought in and made ours.
 *
 * What changed from the shadcn copy: it paints with the picker surface tokens
 * (`picker-*`: the app's popover tokens by default, or the host's palette a
 * picker passes, see src/styles/pickers.css); rounded-xl days; the selected
 * day filled with the accent, today ringed in it (a border, so the keyboard
 * focus ring still shows on top), outside days muted and disabled days faded;
 * 36px cells that grow to 44px on a coarse pointer; and the range /
 * week-number / dropdown-caption styling the app never uses dropped. The date
 * pickers (shared/ui/date-picker) open it in a popover; it can also sit inline.
 */
import * as React from "react";
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from "lucide-react";
import { DayButton, DayPicker, getDefaultClassNames, type ChevronProps, type RootProps } from "react-day-picker";
import { de, el, es, fr, it, ptBR, type DayPickerLocale } from "react-day-picker/locale";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { buttonVariants } from "@/shared/ui/button";

/** DayPicker's month and weekday names for each shipped UI language; English is its own default. */
const DAY_PICKER_LOCALES: Partial<Record<string, DayPickerLocale>> = { de, el, es, fr, it, pt: ptBR };

// The app's focus ring (`.focus-ring`), in the host's ring colour.
const FOCUS = "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-picker-ring/60";

const NAV_BUTTON = cn(
  buttonVariants({ variant: "ghost" }),
  "size-[--cell-size] select-none rounded-xl p-0 text-picker-muted focus-visible:ring-picker-ring/60 focus-visible:ring-offset-0 [@media(hover:hover)]:hover:bg-picker-hover [@media(hover:hover)]:hover:text-picker-foreground aria-disabled:pointer-events-none aria-disabled:opacity-35",
);

function Calendar({
  className,
  classNames,
  showOutsideDays = true,
  components,
  ...props
}: React.ComponentProps<typeof DayPicker>) {
  const defaults = getDefaultClassNames();
  // Month and weekday names, and the grid's labels, in the language on screen
  // (English is DayPicker's own default).
  const { i18n } = useTranslation();
  const locale = DAY_PICKER_LOCALES[i18n.language];

  return (
    <DayPicker
      locale={locale}
      showOutsideDays={showOutsideDays}
      className={cn(
        "group/calendar p-3 text-picker-foreground [--cell-size:2.25rem] [@media(pointer:coarse)]:[--cell-size:2.75rem]",
        className,
      )}
      classNames={{
        root: cn("w-fit", defaults.root),
        months: cn("relative flex flex-col gap-4", defaults.months),
        month: cn("flex w-full flex-col gap-3", defaults.month),
        nav: cn("absolute inset-x-0 top-0 flex w-full items-center justify-between gap-1", defaults.nav),
        button_previous: cn(NAV_BUTTON, defaults.button_previous),
        button_next: cn(NAV_BUTTON, defaults.button_next),
        month_caption: cn(
          "flex h-[--cell-size] w-full items-center justify-center px-[--cell-size]",
          defaults.month_caption,
        ),
        caption_label: cn("select-none text-sm font-semibold tracking-tight", defaults.caption_label),
        month_grid: cn("w-full border-collapse", defaults.month_grid),
        weekdays: cn("flex", defaults.weekdays),
        weekday: cn(
          "w-[--cell-size] select-none text-[0.72rem] font-medium uppercase tracking-wide text-picker-muted",
          defaults.weekday,
        ),
        week: cn("mt-1 flex w-full", defaults.week),
        day: cn("relative select-none p-0 text-center", defaults.day),
        // The day's own look lives on its button (CalendarDayButton), keyed by data attributes.
        today: defaults.today,
        outside: defaults.outside,
        disabled: defaults.disabled,
        hidden: cn("invisible", defaults.hidden),
        ...classNames,
      }}
      components={{
        Root: CalendarRoot,
        Chevron: CalendarChevron,
        DayButton: CalendarDayButton,
        ...components,
      }}
      {...props}
    />
  );
}

// Module-level, not inline in `components`: a component defined during render
// is a new type every render, which would remount the whole month (and drop
// keyboard focus) on each parent update.
function CalendarRoot({ className, rootRef, ...props }: RootProps) {
  return <div data-slot="calendar" ref={rootRef} className={cn(className)} {...props} />;
}

function CalendarChevron({ className, orientation }: ChevronProps) {
  const Icon =
    orientation === "left"
      ? ChevronLeft
      : orientation === "right"
        ? ChevronRight
        : orientation === "up"
          ? ChevronUp
          : ChevronDown;
  return <Icon className={cn("size-4", className)} aria-hidden />;
}

/**
 * One day. react-day-picker moves keyboard focus by re-rendering with the
 * `focused` modifier, so the button focuses itself when it gets it. `day` is
 * taken out only so it is not spread onto the DOM button (its cell already
 * carries `data-day`).
 */
function CalendarDayButton({ className, day: _day, modifiers, ...props }: React.ComponentProps<typeof DayButton>) {
  const ref = React.useRef<HTMLButtonElement>(null);
  React.useEffect(() => {
    if (modifiers.focused) ref.current?.focus();
  }, [modifiers.focused]);

  return (
    <button
      ref={ref}
      type="button"
      data-selected={modifiers.selected || undefined}
      data-today={modifiers.today || undefined}
      data-outside={modifiers.outside || undefined}
      className={cn(
        "flex size-[--cell-size] items-center justify-center rounded-xl border border-transparent text-sm tabular-nums text-picker-foreground transition-colors duration-150",
        FOCUS,
        "[@media(hover:hover)]:hover:bg-picker-hover",
        "data-[outside]:text-picker-muted/80",
        "data-[today]:border-picker-accent/60 data-[today]:font-semibold",
        "data-[selected]:border-picker-accent data-[selected]:bg-picker-accent data-[selected]:font-semibold data-[selected]:text-picker-accent-foreground [@media(hover:hover)]:data-[selected]:hover:bg-picker-accent/90",
        "disabled:pointer-events-none disabled:opacity-35",
        className,
      )}
      {...props}
    />
  );
}

export { Calendar, CalendarDayButton };
