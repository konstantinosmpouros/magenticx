/**
 * The parts of Deep research's details sheet (plan 06): a budget meter, the
 * plan's rows (AI Elements `Task`) and the citation number a Sources row carries
 * (`ResearchSourceNumber`). Written here because no ready-made component is any
 * of these; the rows are the shared `Task`, and the Sources list itself is the
 * answer's own (`SourcesList`).
 */
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "framer-motion";

import type { ResearchBlock } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Task, TaskContent, TaskItem, TaskTrigger } from "@/shared/ui/ai-elements/task";
import { planProgressLabel, type ResearchMeter } from "@/features/chat/lib/researchView";

/** One budget meter: its name, "12 / 25" and a thin bar (scaled, never resized). */
export function BudgetMeter({ meter }: { meter: ResearchMeter }) {
  const reduce = useReducedMotion() ?? false;
  const full = meter.ratio >= 1;
  return (
    <div className="min-w-0" data-testid={`research-meter-${meter.id}`}>
      <div className="flex items-baseline justify-between gap-2 text-[12.5px]">
        <span className="truncate text-muted-foreground">{meter.label}</span>
        <span className={cn("shrink-0 tabular-nums", full ? "font-medium text-warning" : "text-foreground")}>
          {meter.value}
        </span>
      </div>
      <div
        className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted"
        role="meter"
        aria-label={meter.label}
        aria-valuemin={0}
        aria-valuemax={meter.limit}
        aria-valuenow={Math.min(meter.used, meter.limit)}
        aria-valuetext={meter.value}
      >
        <motion.div
          className={cn("h-full w-full origin-left rounded-full", full ? "bg-warning" : "bg-primary/70")}
          initial={false}
          animate={{ scaleX: meter.ratio }}
          transition={{ duration: reduce ? 0 : 0.4, ease: EASE_ENTER }}
        />
      </div>
    </div>
  );
}

/** The plan's questions as AI Elements `Task` rows, each with its status. */
export function ResearchPlanRows({ block, defaultOpen = true }: { block: ResearchBlock; defaultOpen?: boolean }) {
  const { t } = useTranslation("chat");
  const questions = block.plan?.questions ?? [];
  if (!questions.length) return null;
  return (
    <Task defaultOpen={defaultOpen} data-testid="research-plan">
      <TaskTrigger title={`${t("research.plan")} · ${planProgressLabel(block)}`} />
      <TaskContent>
        {questions.map((question) => (
          <TaskItem key={question.id} status={question.status} statusLabel={t(`research.planStatus.${question.status}`)}>
            {question.text}
          </TaskItem>
        ))}
      </TaskContent>
    </Task>
  );
}

/**
 * What research adds to a row of the shared Sources list, after the host and
 * in its muted metadata style: "· [1]" in success colour when the report
 * cites the source — its place in the report's citation order. Nothing for a
 * source the report does not cite.
 */
export function ResearchSourceNumber({ number }: { number: number }) {
  const { t } = useTranslation("chat");
  return (
    <span className="shrink-0" data-testid="research-source-number">
      <span aria-hidden>· </span>
      <span className="font-medium tabular-nums text-success" title={t("research.details.citedAs", { number })}>
        [{number}]
      </span>
      <span className="sr-only">{t("research.details.citedAs", { number })}</span>
    </span>
  );
}
