/**
 * A small segmented control of toggle buttons for the Artifacts page: the
 * header's Grid / List switch and the toolbar's origin (All / Attached / Made
 * by agent). The chosen segment's fill appears in place (SelectedIndicator).
 *
 * Custom rather than the shared `Segmented`: that one is a radiogroup that
 * stretches to fill its row; these sit sized to their labels inside a bar,
 * and an icon-only option (Grid / List) needs its label as the button's name.
 */
import type { LucideIcon } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { SelectedIndicator } from "@/shared/ui/selected-indicator";

export function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
}: {
  /** An option with an icon shows only the icon; its label names the button. */
  options: readonly { id: T; label: string; icon?: LucideIcon }[];
  value: T;
  onChange: (id: T) => void;
  ariaLabel: string;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn("inline-flex flex-shrink-0 items-center gap-0.5 rounded-xl bg-muted p-[3px]", className)}
    >
      {options.map((option) => {
        const active = value === option.id;
        const Icon = option.icon;
        return (
          <button
            key={option.id}
            type="button"
            onClick={() => onChange(option.id)}
            aria-pressed={active}
            aria-label={Icon ? option.label : undefined}
            title={Icon ? option.label : undefined}
            className={cn(
              "relative inline-flex h-[34px] items-center justify-center rounded-[9px] text-[13px] font-medium transition-[color,transform] duration-150 active:scale-[0.97] focus-ring [@media(pointer:coarse)]:min-h-11",
              Icon ? "w-[34px] [@media(pointer:coarse)]:min-w-11" : "px-3",
              active ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {active ? (
              <SelectedIndicator className="absolute inset-0 rounded-[9px] bg-background shadow-sm ring-1 ring-border" />
            ) : null}
            {Icon ? <Icon size={15} aria-hidden className="relative" /> : <span className="relative">{option.label}</span>}
          </button>
        );
      })}
    </div>
  );
}
