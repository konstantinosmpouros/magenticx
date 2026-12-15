/**
 * NumberField: the app's number field, in place of the browser's native
 * `<input type="number">` with its spinners: a field shaped like our `Input`
 * holding the number between a minus and a plus stepper.
 *
 * Built here because shadcn/ui has no number field (its docs point at a plain
 * `Input type="number"`, spinners and all) and Radix has no number primitive;
 * the ones that exist (React Aria's, Ark's) would bring a second component
 * system for one control.
 *
 * It stays a real `type="number"` input, so typing, the browser's ↑ / ↓ steps,
 * `min` / `max` / `step` and form validity work as before; only the native
 * spinners are hidden. The steppers nudge by `step` (1 for `"any"`), clamped
 * to `min` / `max`, and are disabled at a bound. They are not in the tab order:
 * from the keyboard the arrows do the same, as the native spinners did.
 *
 * The value in and out is the field's text, exactly what the native input's
 * `event.target.value` was, so each caller parses it the way it always did.
 * Its look is the app field's; a host whose fields differ (the workflow
 * builder) passes its own border / fill / focus classes through `className`.
 */
import * as React from "react";
import { Minus, Plus } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn, stepNumber } from "@/shared/lib/utils";

export type NumberFieldProps = Omit<
  React.InputHTMLAttributes<HTMLInputElement>,
  "type" | "value" | "onChange" | "min" | "max" | "step" | "size"
> & {
  /** The field's text ("" when empty). */
  value: string;
  /** Called with the new text, typed or stepped. */
  onChange: (text: string) => void;
  min?: number;
  max?: number;
  /** As the native attribute: a number, or `"any"` (steppers then move by 1). */
  step?: number | "any";
  /** `sm` for a field inside a dense row. */
  size?: "md" | "sm";
  /** A unit shown after the number ("s", "ms"). */
  suffix?: React.ReactNode;
  decrementLabel?: string;
  incrementLabel?: string;
  /** The field's frame (width, a host's border / fill / focus colours). */
  className?: string;
  /** The input itself. */
  inputClassName?: string;
};

export function NumberField({
  value,
  onChange,
  min,
  max,
  step,
  size = "md",
  suffix,
  decrementLabel: decrementLabelProp,
  incrementLabel: incrementLabelProp,
  className,
  inputClassName,
  disabled,
  ...inputProps
}: NumberFieldProps) {
  const { t } = useTranslation("common");
  const decrementLabel = decrementLabelProp ?? t("numberField.decrease");
  const incrementLabel = incrementLabelProp ?? t("numberField.increase");
  const current = value.trim() ? Number(value) : NaN;
  const atMin = Number.isFinite(current) && min !== undefined && current <= min;
  const atMax = Number.isFinite(current) && max !== undefined && current >= max;
  const nudge = (direction: 1 | -1) => onChange(String(stepNumber(value, direction, { min, max, step })));

  const stepper = cn(
    "flex shrink-0 items-center justify-center text-muted-foreground transition-colors duration-150",
    "[@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hover:text-foreground",
    "disabled:pointer-events-none disabled:opacity-35 [@media(pointer:coarse)]:w-11",
    size === "md" ? "w-8" : "w-7",
  );

  return (
    <div
      className={cn(
        "flex w-full min-w-0 items-stretch overflow-hidden border border-input bg-background text-foreground ring-offset-background transition-[border-color,box-shadow] duration-150",
        "focus-within:ring-2 focus-within:ring-primary/60 [@media(hover:hover)]:hover:border-foreground/25",
        "has-[input[aria-invalid=true]]:border-destructive [@media(pointer:coarse)]:min-h-11",
        size === "md" ? "h-10 rounded-xl text-sm" : "h-8 rounded-lg text-[13px]",
        disabled && "opacity-50",
        className,
      )}
    >
      <button
        type="button"
        tabIndex={-1}
        aria-label={decrementLabel}
        disabled={disabled || atMin}
        // Keep the caret in the field while stepping.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => nudge(-1)}
        className={stepper}
      >
        <Minus className="h-3.5 w-3.5" aria-hidden />
      </button>
      <input
        {...inputProps}
        type="number"
        value={value}
        min={min}
        max={max}
        step={step}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
        className={cn(
          "min-w-0 flex-1 bg-transparent px-1 text-center tabular-nums outline-none placeholder:text-muted-foreground/80 disabled:cursor-not-allowed",
          "[appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none",
          inputClassName,
        )}
      />
      {suffix ? (
        <span className="flex shrink-0 items-center pr-1 text-xs text-muted-foreground" aria-hidden>
          {suffix}
        </span>
      ) : null}
      <button
        type="button"
        tabIndex={-1}
        aria-label={incrementLabel}
        disabled={disabled || atMax}
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => nudge(1)}
        className={stepper}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
      </button>
    </div>
  );
}
