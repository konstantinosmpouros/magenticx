/**
 * The parts of Deep research's details sheet (plan 06): a budget meter, the
 * plan's rows (AI Elements `Task`) and a source card. Written here because no
 * ready-made component is any of these; the rows are the shared `Task`, and
 * the source card follows the answer's Sources panel row (`AnswerSourcesPanel`)
 * with the research's tier and citation number added.
 */
import { useTranslation } from "react-i18next";
import { motion, useReducedMotion } from "framer-motion";
import { ExternalLink } from "lucide-react";

import type { ResearchBlock } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { Task, TaskContent, TaskItem, TaskTrigger } from "@/shared/ui/ai-elements/task";
import { citationHostname, plainSnippet } from "@/shared/lib/citations";
import { SiteIcon } from "@/shared/ui/site-icon";
import { planProgressLabel, tierLabel, type ResearchMeter, type ResearchSourceRow } from "@/features/chat/lib/researchView";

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
 * One source on the Sources tab: "eur-lex.europa.eu · Primary · [1]" over the
 * full title (two lines at most) and a short excerpt in quotes, the site's
 * own logo first. The whole card is one link to the page (new tab, no
 * referrer): the title's link stretches over it, one target for a pointer and
 * one link for a screen reader.
 */
export function ResearchSourceCard({ row }: { row: ResearchSourceRow }) {
  const { t } = useTranslation("chat");
  const { source, tier, number } = row;
  const host = citationHostname(source.url);
  const excerpt = source.snippet ? plainSnippet(source.snippet) : "";
  return (
    <li
      className="relative min-h-11 rounded-xl border border-border/60 bg-card px-3 py-2.5 transition-colors duration-150 hover:bg-muted/50 has-[a:focus-visible]:ring-2 has-[a:focus-visible]:ring-ring"
      data-testid="research-source"
      data-cited={number !== null}
    >
      <div className="flex min-w-0 items-center gap-1.5 pr-6 text-[11.5px] text-muted-foreground">
        <SiteIcon site={source.url} size={14} />
        <span className="truncate">{host}</span>
        <span aria-hidden>·</span>
        <span className="shrink-0">{tierLabel(tier)}</span>
        {number !== null ? (
          <>
            <span aria-hidden>·</span>
            <span className="shrink-0 font-medium tabular-nums text-success" title={t("research.details.citedAs", { number })}>
              [{number}]
            </span>
          </>
        ) : null}
      </div>
      <a
        href={source.url}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className="mt-1 line-clamp-2 text-[13.5px] font-medium leading-snug text-foreground outline-none after:absolute after:inset-0 after:rounded-xl after:content-['']"
      >
        {source.title || host}
        <span className="sr-only">
          {number !== null ? ` — ${t("research.details.citedAs", { number })}` : ""}
          {` ${t("research.details.opensInNewTab")}`}
        </span>
      </a>
      {excerpt ? (
        <p className="mt-1 line-clamp-3 text-[12px] leading-relaxed text-muted-foreground" data-testid="research-source-excerpt">
          “{excerpt}”
        </p>
      ) : null}
      <ExternalLink className="absolute right-3 top-3 h-3.5 w-3.5 text-muted-foreground" aria-hidden />
    </li>
  );
}
