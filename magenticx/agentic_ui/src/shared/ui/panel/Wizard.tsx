/**
 * A step-by-step editor (plan 50 §3.3): the caller's header with the stepper
 * under it, the current step's rows, and a footer with Back, "Step n of m"
 * and Next (Done on the last step). Every step stays mounted, so what was
 * typed survives Back / Next; only the current one shows.
 *
 * Uncontrolled by default (`initial`); pass `step` + `onStepChange` to drive
 * it from outside (an issue that opens a given step).
 */
import { useState, type ReactNode } from "react";
import { ArrowLeft, ArrowRight, Check } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { BTN_GHOST, BTN_PRIMARY } from "@/shared/lib/consts/panel";
import type { WizardStep } from "@/shared/lib/types/ui";
import { Stepper } from "./Stepper";

export function Wizard({
  header,
  steps,
  compact,
  onDone,
  initial = 0,
  step,
  onStepChange,
  doneLabel,
}: {
  /** Renders the header; put the given stepper under the title (`PanelHeader` children). */
  header: (stepper: ReactNode) => ReactNode;
  steps: ReadonlyArray<WizardStep>;
  compact: boolean;
  onDone: () => void;
  initial?: number;
  step?: number;
  onStepChange?: (index: number) => void;
  doneLabel?: string;
}) {
  const { t } = useTranslation("common");
  const clamp = (i: number) => Math.max(0, Math.min(i, steps.length - 1));
  const [own, setOwn] = useState(() => clamp(initial));
  const [dirn, setDirn] = useState(1);
  const at = clamp(step ?? own);
  const go = (i: number) => {
    if (i < 0 || i >= steps.length || i === at) return;
    setDirn(i > at ? 1 : -1);
    setOwn(i);
    onStepChange?.(i);
  };
  const last = at === steps.length - 1;
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {header(<Stepper steps={steps} at={at} onJump={go} compact={compact} />)}
      <div className="scrollbar-muted min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]">
        {steps.map((s, i) => (
          <div
            key={s.id}
            hidden={i !== at}
            role="group"
            aria-label={s.label}
            className={cn(
              "mx-step-in space-y-6 px-5 pb-6 pt-5",
              dirn < 0 && "mx-step-back",
              !compact && "min-h-[280px]",
            )}
          >
            {s.content}
          </div>
        ))}
      </div>
      <footer className="flex flex-shrink-0 items-center gap-3 border-t border-border/50 bg-card px-5 pb-[max(env(safe-area-inset-bottom),14px)] pt-3 sm:pb-3.5">
        <button
          type="button"
          onClick={() => go(at - 1)}
          disabled={at === 0}
          className={cn(BTN_GHOST, "-ml-2.5 disabled:pointer-events-none disabled:opacity-0")}
        >
          <ArrowLeft className="h-3.5 w-3.5" aria-hidden /> {t("actions.back")}
        </button>
        <span
          className="flex-1 text-center text-xs tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {t("wizard.position", { number: at + 1, count: steps.length })}
        </span>
        <button
          type="button"
          onClick={() => (last ? onDone() : go(at + 1))}
          className={cn(BTN_PRIMARY, "h-8 min-w-[5.5rem] rounded-lg px-3")}
        >
          {last ? (
            <>
              <Check className="h-3.5 w-3.5" aria-hidden /> {doneLabel ?? t("actions.done")}
            </>
          ) : (
            <>
              {t("wizard.next")} <ArrowRight className="h-3.5 w-3.5" aria-hidden />
            </>
          )}
        </button>
      </footer>
    </div>
  );
}
