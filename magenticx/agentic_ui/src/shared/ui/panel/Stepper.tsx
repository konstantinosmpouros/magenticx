/**
 * A wizard's stepper (plan 50 §3.3): a number per step (a check once passed),
 * its label and a connecting line; the current step highlighted, a red dot on
 * a step with issues, and every step a button straight to it. On a phone
 * (`compact`) only the current step keeps its label.
 *
 * Written here rather than taken from a kit: shadcn ships no stepper, and this
 * one is the approved preview's (`automations-app/src/ui/panel.tsx`).
 */
import { Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import type { WizardStep } from "@/shared/lib/types/ui";

export function Stepper({
  steps,
  at,
  onJump,
  compact,
}: {
  steps: ReadonlyArray<Pick<WizardStep, "id" | "label" | "issue">>;
  /** The current step's index. */
  at: number;
  onJump: (index: number) => void;
  compact: boolean;
}) {
  const { t } = useTranslation("common");
  return (
    <ol className="flex items-center" aria-label={t("wizard.steps")}>
      {steps.map((s, i) => {
        const done = i < at;
        const current = i === at;
        return (
          <li
            key={s.id}
            className={cn("flex min-w-0 items-center", i < steps.length - 1 && "flex-1")}
          >
            <button
              type="button"
              onClick={() => onJump(i)}
              aria-current={current ? "step" : undefined}
              aria-label={
                s.issue
                  ? t("wizard.stepWithIssue", { number: i + 1, label: s.label })
                  : t("wizard.step", { number: i + 1, label: s.label })
              }
              data-issue={s.issue ? "" : undefined}
              className={cn(
                "group relative flex min-w-0 flex-shrink-0 items-center gap-2 rounded-full py-1 pr-2 text-left transition-colors focus-ring",
                // 44px hit area on touch screens, the dot itself stays 22px.
                "after:absolute after:inset-x-0 after:top-1/2 after:h-11 after:-translate-y-1/2 after:content-[''] [@media(pointer:fine)]:after:hidden",
                compact && !current && "pr-0",
              )}
            >
              <span
                className={cn(
                  "relative flex h-[22px] w-[22px] flex-shrink-0 items-center justify-center rounded-full text-[11px] font-semibold tabular-nums transition-[background-color,color,box-shadow] duration-200",
                  current
                    ? "bg-primary text-primary-foreground shadow-[0_0_0_4px_hsl(var(--primary)/0.14)]"
                    : done
                      ? "bg-primary/[0.14] text-primary"
                      : "border border-border bg-background text-muted-foreground group-hover:border-foreground/30 group-hover:text-foreground",
                )}
              >
                {done && !s.issue ? (
                  <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
                ) : (
                  i + 1
                )}
                {s.issue ? (
                  <span
                    className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-destructive ring-2 ring-card"
                    aria-hidden
                  />
                ) : null}
              </span>
              {!compact || current ? (
                <span
                  className={cn(
                    "truncate text-[12.5px] transition-colors",
                    current
                      ? "font-semibold text-foreground"
                      : "font-medium text-muted-foreground group-hover:text-foreground",
                  )}
                >
                  {s.label}
                </span>
              ) : null}
            </button>
            {i < steps.length - 1 ? (
              <span
                className={cn(
                  "mx-2 h-px min-w-3 flex-1 transition-colors duration-300",
                  i < at ? "bg-primary/45" : "bg-border",
                )}
                aria-hidden
              />
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
