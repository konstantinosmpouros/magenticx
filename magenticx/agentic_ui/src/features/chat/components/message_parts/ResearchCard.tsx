/**
 * One Deep research run in the chat (plan 06 §5): not a stream of tool steps
 * but ONE card on the shared command-card shell. While it runs: the stage
 * with a shimmer, the plan's questions as rows with their status (AI
 * Elements `Task`), the last few log lines sliding in, the sites it found as
 * favicons, its budget meters (sources, searches, time against the depth's
 * limits), a thin progress bar, Stop and Details. Waiting on the user, it says
 * on what ("Waiting for your answers" / "Waiting for you to start the plan"),
 * calmly. When the report arrives the card morphs (a shared `layoutId`) into
 * the report tile (`ResearchReportTile`).
 *
 * Ended without a report: stopped by the user ("Stopped · draft kept" when
 * the report file existed), its pause expired ("Plan expired — send again"),
 * failed, or it simply answered in chat (a quiet line, never a failure).
 *
 * Its state is the answer's `ResearchBlock` (folded from the card events, so
 * it replays on reload) and the run's status; the conversation around it
 * (`ResearchRunsContext`) gives Stop and the follow-up state. The answer's
 * search and read steps are hidden under it (`TimelineSequence`) and shown
 * by its details sheet. Written from scratch: no ready-made component is a
 * research card; it uses the shared card shell, AI Elements `Task`, the sheet
 * and `SiteIcon`.
 */
import { useTranslation } from "react-i18next";
import { useCallback, useMemo, useState, type MouseEvent } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { PanelRightOpen, Square, Telescope } from "lucide-react";

import type { ResearchBlock, RunTimeline } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useCanvasOpener } from "@/features/chat/lib/canvasOpener";
import { useResearchRuns } from "@/features/chat/lib/researchContext";
import {
  answerSources,
  recentResearchLog,
  RESEARCH_CARD_WIDTH,
  researchCardPhase,
  researchMeters,
  researchProgress,
  researchSetupLabel,
  researchStageLabel,
  researchStatusLabel,
  sourceSites,
  type ResearchCardStatus,
  type ResearchRunStatus,
} from "@/features/chat/lib/researchView";
import {
  CommandCardButton,
  CommandCardFooter,
  CommandCardHeading,
  CommandCardSurface,
} from "./command_card/CommandCard";
import { BudgetMeter, ResearchKicker, ResearchPlanRows, ResearchStatusBadge, SiteStack } from "./ResearchParts";
import { ResearchDetails } from "./ResearchDetails";
import { ResearchReportTile } from "./ResearchReportTile";

const MORPH = { duration: 0.36, ease: EASE_ENTER };

function RunningCard({
  block,
  timeline,
  waiting,
  updating,
  title,
  onStop,
  onDetails,
}: {
  block: ResearchBlock;
  timeline: RunTimeline | null;
  waiting: boolean;
  updating: boolean;
  title: string;
  onStop: (() => void) | null;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const reduce = useReducedMotion() ?? false;
  const log = recentResearchLog(block, !waiting);
  const progress = researchProgress(block);
  // Before it has searched (asking its questions), empty meters say nothing.
  const meters = waiting && !block.counters?.toolCalls ? [] : researchMeters(block);
  const sources = answerSources(timeline);
  const { sites, more } = sourceSites(sources);
  const setup = researchSetupLabel(block);
  const stage = researchStageLabel(block);
  const status: ResearchCardStatus = waiting ? "waiting" : updating ? "updating" : "running";
  return (
    <CommandCardSurface
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", { title, status: researchStatusLabel(status) })}
      aria-busy={!waiting}
      data-testid="research-card"
      data-stage={block.stage}
      data-waiting={waiting || undefined}
    >
      <div className="relative px-4 pb-2 pt-3.5">
        <ResearchKicker>
          <span aria-hidden className="text-muted-foreground/60">·</span>
          <AnimatePresence mode="wait" initial={false}>
            <motion.span
              key={stage}
              initial={reduce ? false : { opacity: 0, y: 3 }}
              animate={{ opacity: 1, y: 0 }}
              exit={reduce ? undefined : { opacity: 0 }}
              transition={{ duration: 0.18, ease: EASE_ENTER }}
              className={cn(
                "min-w-0 truncate normal-case tracking-normal text-[12px] font-medium",
                waiting ? "text-muted-foreground" : "shimmer-text motion-safe:animate-shimmer-text",
              )}
              data-testid="research-stage"
            >
              {stage}
            </motion.span>
          </AnimatePresence>
        </ResearchKicker>
        <CommandCardHeading
          title={title}
          caption={setup ?? t("research.setupPending")}
          status={<ResearchStatusBadge status={status} testId="research-status" />}
          action={
            onStop && !waiting ? (
              <button
                type="button"
                onClick={onStop}
                className="touch-hit relative inline-flex h-8 items-center gap-1 rounded-full px-2.5 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
                aria-label={t("research.stopAria")}
              >
                <Square className="h-3 w-3" aria-hidden /> {t("research.stop")}
              </button>
            ) : null
          }
        />
        {block.plan?.questions.length ? (
          <div className="mt-3">
            <ResearchPlanRows block={block} />
          </div>
        ) : null}
        {log.length ? (
          <ol className="mt-3 space-y-1" aria-label={t("research.activity")}>
            <AnimatePresence initial={false}>
              {log.map((line) => (
                <motion.li
                  key={line.key}
                  layout={reduce ? false : "position"}
                  initial={reduce ? false : { opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={reduce ? undefined : { opacity: 0 }}
                  transition={{ duration: 0.24, ease: EASE_ENTER }}
                  className="flex items-start gap-2 text-[12.5px]"
                >
                  <span className="mt-[7px] flex h-1.5 w-1.5 flex-shrink-0">
                    <span
                      className={cn(
                        "h-1.5 w-1.5 rounded-full",
                        line.kind === "error" ? "bg-destructive" : line.finished ? "bg-muted-foreground/40" : "bg-primary",
                        !line.finished && !waiting && "motion-safe:animate-pulse",
                      )}
                      aria-hidden
                    />
                  </span>
                  <span className={cn("min-w-0 truncate", line.finished ? "text-muted-foreground" : "text-foreground")}>
                    {line.text}
                  </span>
                </motion.li>
              ))}
            </AnimatePresence>
          </ol>
        ) : null}
        {meters.length ? (
          <div className="mt-3.5 grid grid-cols-3 gap-3" data-testid="research-meters">
            {meters.map((meter) => (
              <BudgetMeter key={meter.id} meter={meter} compact />
            ))}
          </div>
        ) : null}
      </div>
      <div
        className="relative h-0.5 overflow-hidden bg-border/50"
        role="progressbar"
        aria-label={t("research.progress")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(progress * 100)}
      >
        <motion.div
          className="h-full w-full origin-left bg-primary"
          initial={false}
          animate={{ scaleX: progress }}
          transition={{ duration: reduce ? 0 : 0.4, ease: EASE_ENTER }}
        />
      </div>
      <CommandCardFooter testId="research-card-footer">
        {/* What it found so far on the left, Details on the right, on one row at every width. */}
        <span className="mr-auto inline-flex min-w-0 items-center gap-2 px-1 text-[11.5px] text-muted-foreground">
          {sources.length ? (
            <>
              <SiteStack sites={sites} more={more} />
              {/* The run's own count (the Sources meter's), never fewer than the sites shown. */}
              <span className="tabular-nums">
                {t("research.sourceCount", { count: Math.max(block.counters?.sources ?? 0, sources.length) })}
              </span>
            </>
          ) : waiting ? (
            t("research.noteWaiting")
          ) : null}
        </span>
        <CommandCardButton quiet onClick={onDetails} className="gap-1.5 px-3 text-primary hover:text-primary">
          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden /> {t("research.detailsButton")}
        </CommandCardButton>
      </CommandCardFooter>
    </CommandCardSurface>
  );
}

/** A research that ended without a report: stopped, expired or failed. */
function EndedCard({
  phase,
  block,
  title,
  onOpenReport,
  onDetails,
}: {
  phase: "stopped" | "expired" | "failed";
  block: ResearchBlock;
  title: string;
  onOpenReport: ((event: MouseEvent<HTMLElement>) => void) | null;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const kept = Boolean(block.documentPath);
  const what =
    phase === "expired"
      ? t("research.expiredText")
      : phase === "stopped"
        ? kept
          ? t("research.stoppedKept")
          : t("research.stoppedNothing")
        : t("research.failedText");
  const setup = researchSetupLabel(block);
  return (
    <CommandCardSurface
      entrance
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", { title, status: researchStatusLabel(phase) })}
      data-testid="research-ended"
      data-phase={phase}
    >
      <div className="px-4 pb-3.5 pt-3.5">
        <ResearchKicker />
        <CommandCardHeading
          title={title}
          caption={setup ?? t("research.kicker")}
          status={<ResearchStatusBadge status={phase} testId="research-status" />}
        />
        <p className="mt-2 text-[12.5px] leading-5 text-muted-foreground" data-testid="research-ended-text">
          {what}
        </p>
      </div>
      <CommandCardFooter testId="research-card-footer">
        {kept && onOpenReport ? (
          <CommandCardButton onClick={onOpenReport}>{t("research.openDraft")}</CommandCardButton>
        ) : null}
        <CommandCardButton quiet onClick={onDetails}>
          {t("research.detailsButton")}
        </CommandCardButton>
      </CommandCardFooter>
    </CommandCardSurface>
  );
}

export function ResearchCard({
  block,
  run,
  messageId,
  timeline,
}: {
  block: ResearchBlock;
  run: ResearchRunStatus;
  /** The answer this research is in (its turn in the conversation). */
  messageId?: string;
  /** The whole answer: its sources and its search / read steps. */
  timeline: RunTimeline | null;
}) {
  const { t } = useTranslation("chat");
  const compact = useIsMobile();
  const runs = useResearchRuns();
  const openCanvas = useCanvasOpener();
  const turn = messageId && runs ? runs.turnOf(messageId) : null;
  const [detailsOpen, setDetailsOpen] = useState(false);
  const phase = researchCardPhase(block, run);
  const updating = Boolean(turn?.followUp);
  const title = block.report?.title || block.title || turn?.previousTitle || t("research.newResearch");
  const path = block.report?.documentPath ?? block.documentPath;
  const openReport = useMemo(
    () =>
      path && openCanvas ? (event: MouseEvent<HTMLElement>) => openCanvas(path, event.currentTarget) : null,
    [openCanvas, path],
  );
  const openDetails = useCallback(() => setDetailsOpen(true), []);
  const layoutId = `research-${messageId ?? "answer"}-${block.id}`;

  let body;
  if (phase === "tile" && turn?.supersededBy === "updated") {
    // A follow-up below revised this report: its tile there is the current one.
    body = (
      <motion.p
        key="superseded"
        className="flex items-center gap-2 text-[13px] text-muted-foreground"
        data-testid="research-superseded"
      >
        <Telescope className="h-3.5 w-3.5" aria-hidden />
        {t("research.earlierVersion", { title })}
      </motion.p>
    );
  } else if (phase === "tile") {
    body = (
      <motion.div key="tile" layoutId={layoutId} transition={{ layout: MORPH }}>
        <ResearchReportTile
          block={block}
          report={block.report!}
          timeline={timeline}
          updating={turn?.supersededBy === "updating"}
          onOpenReport={openReport}
          onDetails={openDetails}
        />
      </motion.div>
    );
  } else if (phase === "running" || phase === "waiting") {
    body = (
      <motion.div key="card" layoutId={layoutId} transition={{ layout: MORPH }}>
        <RunningCard
          block={block}
          timeline={timeline}
          waiting={phase === "waiting"}
          updating={updating}
          title={title}
          onStop={runs?.onStop ?? null}
          onDetails={openDetails}
        />
      </motion.div>
    );
  } else if (phase === "answered") {
    // It replied in chat without writing a report (it asked, or just
    // answered): a quiet line, never a failure.
    body = (
      <motion.p
        key="answered"
        className="flex items-center gap-2 text-[12.5px] text-muted-foreground"
        data-testid="research-answered"
      >
        <Telescope className="h-3.5 w-3.5" aria-hidden />
        {t("research.answered")}
      </motion.p>
    );
  } else {
    body = (
      <motion.div key={phase}>
        <EndedCard phase={phase} block={block} title={title} onOpenReport={openReport} onDetails={openDetails} />
      </motion.div>
    );
  }

  return (
    <LayoutGroup id={layoutId}>
      <AnimatePresence mode="popLayout" initial={false}>
        {body}
      </AnimatePresence>
      <ResearchDetails
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        compact={compact}
        block={block}
        title={title}
        running={phase === "running" || phase === "waiting"}
        timeline={timeline}
        runId={messageId ?? ""}
      />
    </LayoutGroup>
  );
}
