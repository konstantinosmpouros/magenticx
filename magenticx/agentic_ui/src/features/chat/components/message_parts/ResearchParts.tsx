/**
 * The parts Deep research's card, report tile and details sheet share (plan
 * 06): the status badge (the shared command-card badge with research's
 * statuses), the "DEEP RESEARCH" kicker, the favicon stack of the sites it
 * read, a budget meter and the plan's rows (AI Elements `Task`). Written here
 * because no ready-made component is any of these; each is built on the
 * shared shell, `StatusChip`, `SiteIcon` and `Task`.
 */
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import {
  AlertTriangle,
  CheckCircle2,
  CircleStop,
  Clock,
  LoaderCircle,
  MessageCircleQuestion,
  Telescope,
} from "lucide-react";

import type { ResearchBlock } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { SiteIcon } from "@/shared/ui/site-icon";
import { Task, TaskContent, TaskItem, TaskTrigger } from "@/shared/ui/ai-elements/task";
import {
  planProgressLabel,
  researchStatusLabel,
  type ResearchCardStatus,
  type ResearchMeter,
} from "@/features/chat/lib/researchView";
import { CommandCardStatusBadge, type CommandCardStatusLook } from "./command_card/CommandCard";

const STATUS_LOOK: Record<ResearchCardStatus, CommandCardStatusLook> = {
  running: { tone: "neutral", icon: LoaderCircle, spin: true },
  updating: { tone: "neutral", icon: LoaderCircle, spin: true },
  waiting: { tone: "neutral", icon: MessageCircleQuestion },
  done: { tone: "positive", icon: CheckCircle2 },
  partial: { tone: "warning", icon: AlertTriangle },
  stopped: { tone: "muted", icon: CircleStop },
  expired: { tone: "muted", icon: Clock },
  failed: { tone: "destructive", icon: AlertTriangle },
};

/** The card's status badge: an icon and its words, never colour alone. */
export function ResearchStatusBadge({ status, testId }: { status: ResearchCardStatus; testId?: string }) {
  return (
    <CommandCardStatusBadge
      status={status}
      look={STATUS_LOOK[status]}
      label={researchStatusLabel(status)}
      testId={testId}
    />
  );
}

/** The small "DEEP RESEARCH" line over a card's title. */
export function ResearchKicker({ children }: { children?: ReactNode }) {
  const { t } = useTranslation("chat");
  return (
    <p className="mb-1 flex min-w-0 items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-primary/80">
      <Telescope className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="shrink-0">{t("research.kicker")}</span>
      {children}
    </p>
  );
}

/** The sites the research read, as overlapping favicons, and "+N". Decorative: the count beside it is the words. */
export function SiteStack({ sites, more }: { sites: string[]; more: number }) {
  const reduce = useReducedMotion() ?? false;
  if (!sites.length) return null;
  return (
    <span className="flex items-center" aria-hidden>
      <AnimatePresence initial={false}>
        {sites.map((site, index) => (
          <motion.span
            key={site}
            initial={reduce ? false : { opacity: 0, scale: 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.2, ease: EASE_ENTER }}
            className={cn(
              "grid h-5 w-5 place-items-center rounded-full bg-card ring-2 ring-card",
              index > 0 && "-ml-1.5",
            )}
          >
            <SiteIcon site={site} size={14} />
          </motion.span>
        ))}
      </AnimatePresence>
      {more ? <span className="ml-1 text-[11px] tabular-nums text-muted-foreground">+{more}</span> : null}
    </span>
  );
}

/** One budget meter: its name, "12 / 25" and a thin bar (scaled, never resized). */
export function BudgetMeter({ meter, compact = false }: { meter: ResearchMeter; compact?: boolean }) {
  const reduce = useReducedMotion() ?? false;
  const full = meter.ratio >= 1;
  return (
    <div className="min-w-0" data-testid={`research-meter-${meter.id}`}>
      <div className={cn("flex items-baseline justify-between gap-2", compact ? "text-[11px]" : "text-[12.5px]")}>
        <span className="truncate text-muted-foreground">{meter.label}</span>
        <span className={cn("shrink-0 tabular-nums", full ? "font-medium text-warning" : "text-foreground")}>
          {meter.value}
        </span>
      </div>
      <div
        className={cn("mt-1 overflow-hidden rounded-full bg-muted", compact ? "h-1" : "h-1.5")}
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

