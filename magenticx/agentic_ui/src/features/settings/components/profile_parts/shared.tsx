import { useId, type ReactNode } from "react";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/shared/ui/tooltip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";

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
  description?: string;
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
          {description ? <p className="mt-0.5 text-xs text-muted-foreground">{description}</p> : null}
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
