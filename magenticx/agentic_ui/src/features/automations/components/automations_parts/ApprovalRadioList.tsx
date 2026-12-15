/**
 * The schedule panel's Approvals step: the four approval modes as a vertical
 * radio list, the chosen one marked in place (SelectedIndicator: it fades,
 * never slides).
 *
 * Custom rather than shadcn's RadioGroup: that component needs
 * `@radix-ui/react-radio-group`, which is not a dependency here (and adding
 * one is out of this change's scope). It is a plain `radiogroup` of
 * `role="radio"` buttons, so each mode is one Tab stop, Space/Enter picks it,
 * and the group can take focus when a submit finds no mode chosen.
 */
import { useTranslation } from "react-i18next";

import type { ApprovalMode } from "@/shared/lib/types";
import { APPROVAL_MODES, APPROVAL_MODE_LABELS } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";

export function ApprovalRadioList({
  value,
  onChange,
  invalid,
}: {
  value: ApprovalMode | null;
  onChange: (mode: ApprovalMode) => void;
  /** Submitted with no mode: the group reads invalid and takes focus. */
  invalid: boolean;
}) {
  const { t } = useTranslation("automations");
  return (
    <div
      role="radiogroup"
      aria-label={t("form.steps.approvals")}
      aria-invalid={invalid}
      tabIndex={-1}
      className="space-y-1.5 rounded-xl focus-visible:outline-none"
    >
      {APPROVAL_MODES.map((mode) => {
        const selected = value === mode;
        return (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(mode)}
            className={cn(
              "relative flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors duration-150 focus-ring [@media(pointer:coarse)]:min-h-11",
              selected
                ? "border-primary/60"
                : invalid
                  ? "border-destructive/60 [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))]"
                  : "border-border [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))]",
            )}
          >
            {selected ? <SelectedIndicator className="absolute inset-0 rounded-xl bg-primary/[0.06]" /> : null}
            <span
              aria-hidden
              className={cn(
                "relative grid h-4 w-4 flex-shrink-0 place-items-center rounded-full border-2 transition-colors duration-150",
                selected ? "border-primary" : "border-border",
              )}
            >
              {selected ? <SelectedIndicator className="block h-1.5 w-1.5 rounded-full bg-primary" /> : null}
            </span>
            <span className="relative text-[13.5px] font-medium text-foreground">
              {APPROVAL_MODE_LABELS[mode]}
            </span>
          </button>
        );
      })}
    </div>
  );
}
