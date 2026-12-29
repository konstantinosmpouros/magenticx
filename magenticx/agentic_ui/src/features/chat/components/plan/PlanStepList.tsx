/**
 * A plan's steps as a compact list, one line each with its mark and how long it
 * took: the conversation panel's Plan tab and the plan under the working answer
 * (LivePlan). The full panel in the centre draws the larger PlanChecklist.
 */
import { Check, Circle, CircleDashed } from "lucide-react";

import {
  formatStepDuration,
  planStepLabel,
  type PlanStep,
  type PlanStepState,
} from "@/features/chat/lib/conversationPlans";
import { cn } from "@/shared/lib/utils";
import { LiveDot, ROW_ICON } from "../conversation_panel/PanelParts";

function StepIcon({ state }: { state: PlanStepState }) {
  if (state === "active") return <LiveDot />;
  if (state === "done") return <Check className={cn(ROW_ICON, "text-primary")} aria-hidden />;
  const Icon = state === "stopped" ? CircleDashed : Circle;
  return <Icon className={cn(ROW_ICON, "opacity-50")} aria-hidden />;
}

export function PlanStepList({ steps, label }: { steps: PlanStep[]; label: string }) {
  return (
    <ol aria-label={label}>
      {steps.map((step, index) => {
        const active = step.state === "active";
        return (
          <li
            key={step.key}
            aria-label={planStepLabel(step, index, steps.length)}
            aria-current={active ? "step" : undefined}
            className={cn(
              "flex min-h-8 gap-2.5 rounded-lg px-2 py-1.5 text-[13px] leading-5 text-muted-foreground transition-colors duration-200",
              active && "bg-[hsl(var(--hover-surface))] text-foreground",
            )}
          >
            <span className="grid h-5 w-4 shrink-0 place-items-center">
              <StepIcon state={step.state} />
            </span>
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{step.content}</span>
            <span className="shrink-0 text-xs leading-5 tabular-nums text-muted-foreground/80">
              {formatStepDuration(step.durationMs)}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
