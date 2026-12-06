import { useId, type ReactNode } from "react";
import { cn } from "@/shared/lib/utils";
import { NA } from "@/shared/lib/consts";
import type { InfoRow } from "@/shared/lib/types";
import { InfoCard, SoftPanel, ToggleSwitch } from "@/shared/ui/surfaces";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";

export const InfoRowsCard = ({
  eyebrow,
  title,
  description,
  rows,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  rows: InfoRow[];
}) => (
  <InfoCard eyebrow={eyebrow} title={title} description={description}>
    <SoftPanel className="max-w-full divide-y divide-border/40 overflow-hidden">
      {rows.map((row) => (
        <div
          key={row.label}
          className="grid min-w-0 gap-2 px-5 py-4 max-[420px]:px-4 md:grid-cols-[minmax(0,10rem),1fr]"
        >
          <div className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground">
            {row.label}
          </div>
          <div className="min-w-0">
            <p
              className={cn(
                "break-words text-sm font-medium text-foreground [overflow-wrap:anywhere]",
                row.value === NA && "text-muted-foreground",
              )}
            >
              {row.value}
            </p>
            {row.hint ? <p className="mt-1 text-xs text-muted-foreground">{row.hint}</p> : null}
          </div>
        </div>
      ))}
    </SoftPanel>
  </InfoCard>
);

export const MetricCard = ({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint: string;
}) => (
  <SoftPanel className="px-4 py-3">
    <p className="text-[11px] font-semibold uppercase tracking-[0.22em] text-muted-foreground">
      {label}
    </p>
    <p className="mt-2 text-xl font-semibold tracking-tight text-foreground">{value}</p>
    <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
  </SoftPanel>
);

// A titled settings row with a trailing toggle — one preference per row inside
// a SoftPanel stack.
export const PrefToggleRow = ({
  title,
  description,
  checked,
  disabled = false,
  disabledReason,
  onToggle,
  hint,
  tour,
}: {
  title: string;
  description: string;
  checked: boolean;
  disabled?: boolean;
  /**
   * Why the switch cannot be used right now. It is then disabled but stays
   * focusable (aria-disabled), says why in a tooltip, and points at the hint.
   */
  disabledReason?: string;
  onToggle?: () => void;
  /** One line under the description (what the preference still needs). */
  hint?: ReactNode;
  /** The coach-mark tour's `data-tour` value for this row. */
  tour?: string;
}) => {
  const hintId = useId();
  const blocked = Boolean(disabledReason);
  const toggle = (
    <ToggleSwitch
      checked={checked}
      disabled={disabled || blocked}
      focusableWhenDisabled={blocked}
      onToggle={onToggle}
      label={title}
      describedBy={hint ? hintId : undefined}
    />
  );
  return (
    <div data-tour={tour} className="px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <div className="min-w-0">
          <p className="text-[13.5px] font-medium text-foreground">{title}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>
          {hint ? <div id={hintId}>{hint}</div> : null}
        </div>
        <div className="flex shrink-0 items-center gap-3">
          {blocked ? (
            <TooltipProvider delayDuration={150}>
              <Tooltip>
                {/* The span takes the hover; the switch's focus bubbles to it, so
                    a keyboard user gets the reason too. */}
                <TooltipTrigger asChild>
                  <span className="inline-flex">{toggle}</span>
                </TooltipTrigger>
                <TooltipContent side="left" className={`${PREMIUM_MENU_CLASS} max-w-[16rem] text-xs leading-relaxed`}>
                  {disabledReason}
                </TooltipContent>
              </Tooltip>
            </TooltipProvider>
          ) : (
            toggle
          )}
        </div>
      </div>
    </div>
  );
};
