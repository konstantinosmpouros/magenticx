/**
 * One research in the chat (plan 06 §5), Research or Deep research: not a
 * stream of tool steps but ONE work card (`command_card/`). Each has a scene of
 * its own: Research the question in daylight with the sites round it
 * (`ResearchScene`), Deep research its questions as stars under a telescope
 * (`DeepResearchScene`).
 *
 * While it works: the title and the time, the one live step ("Reading
 * eur-lex.europa.eu…") and Stop; under them how far it is (a bar with a piece
 * per question, or the question it studies), which opens the plan's questions
 * with their state and Details. When the report arrives the same card shows it:
 * what it holds in one line, Open report, Details, and a download when the
 * answer has the file. A `partial` report says "Partial" (the budget that ended
 * it is its accessible text and tooltip), a `stopped` one "Stopped", and one a
 * follow-up revises "Updating…". The log, the meters and the sources live in
 * the details panel (`ResearchDetails`), never on the card. It exists only from
 * the research's start (the plan started): the conversation before it is
 * ordinary chat.
 *
 * A run that ended without a report is the head alone with its own line and
 * action: stopped ("Stopped · draft kept" with Open draft when the file
 * existed), failed, or it answered in chat (never a failure). A report a later
 * answer revised is one quiet line.
 *
 * With a report (or a kept draft) the card is clicked whole: one button laid
 * under its content, its other actions sibling buttons over it. Where there is
 * no canvas (a share, the agent map) it is not.
 *
 * Its state is the answer's `ResearchBlock` (folded from the card events, so
 * it replays on reload) and the run's status; the conversation around it
 * (`ResearchRunsContext`) gives Stop and the follow-up state. The answer's
 * search and read steps are hidden under it (`TimelineSequence`) and shown by
 * the details panel.
 */
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { motion } from "framer-motion";
import { Download, PanelRight } from "lucide-react";

import type { AttachmentOut, MessageOut, ResearchBlock, ResearchReport, RunTimeline } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useCanvasOpener } from "@/features/chat/lib/canvasOpener";
import { formatAgentDuration } from "@/features/chat/lib/agentMap";
import { useSideDock } from "@/shared/lib/sideDock";
import { useResearchElapsed } from "@/features/chat/hooks/useResearchElapsed";
import { useResearchRuns } from "@/features/chat/lib/researchContext";
import {
  answerSources,
  exhaustedLabel,
  planProgressLabel,
  reportAttachment,
  RESEARCH_MODE_ICONS,
  researchModeLabel,
  researchCardPhase,
  researchLiveLine,
  researchProgress,
  researchQuestionNumber,
  researchQuestions,
  researchReportLine,
  researchSegments,
  researchSites,
  researchSourceCount,
  researchStatusLabel,
  type ResearchCardPhase,
  type ResearchCardStatus,
  type ResearchQuestion,
  type ResearchRunStatus,
} from "@/features/chat/lib/researchView";
import { CommandCardButton, CommandCardScene, CommandCardSurface } from "./command_card/CommandCard";
import {
  CommandCardActions,
  CommandCardBody,
  CommandCardHead,
  CommandCardIconButton,
  CommandCardLine,
  CommandCardNotice,
  CommandCardSteps,
  CommandCardStop,
  CommandCardSwap,
  CommandCardWork,
} from "./command_card/CommandCardParts";
import { useCardOnScreen, useCardTransition } from "./command_card/cardMotion";
import { OPEN_SURFACE, OpenCue } from "./command_card/OpenSurface";
import { DeepResearchScene } from "./command_card/scenes/DeepResearchScene";
import { ResearchScene } from "./command_card/scenes/ResearchScene";
import { ResearchDetails } from "./ResearchDetails";

type Click = (event: MouseEvent<HTMLElement>) => void;

/** The time it has worked: a component of its own, so only this renders again every second. */
function ResearchTime({ block }: { block: ResearchBlock }) {
  const seconds = useResearchElapsed(block.counters, useCardOnScreen());
  return seconds ? <>{formatAgentDuration(seconds * 1000)}</> : null;
}

/** Research's measure: a piece per question, the one at work half lit; without a plan one bar that fills. */
function ResearchBar({ block, questions }: { block: ResearchBlock; questions: readonly ResearchQuestion[] }) {
  const { t } = useTranslation("chat");
  const transition = useCardTransition();
  const value = researchProgress(block);
  const fill = (key: number | string, state: "done" | "live" | "ahead" | undefined, share: number) => (
    <span key={key} data-segment={state} className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted-foreground/20">
      <motion.span
        className="block h-full w-full origin-left rounded-full bg-[hsl(var(--research))]"
        initial={false}
        animate={state ? { opacity: share } : { scaleX: share }}
        transition={transition({ duration: 0.3, ease: EASE_ENTER })}
      />
    </span>
  );
  return (
    <span
      className="flex min-w-0 flex-1 gap-1.5"
      role="progressbar"
      aria-label={t("research.progress")}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={Math.round(value * 100)}
      aria-valuetext={planProgressLabel({ plan: { questions: [...questions], note: null } }) ?? undefined}
    >
      {questions.length
        ? researchSegments(questions).map((state, index) =>
            fill(index, state, state === "done" ? 1 : state === "live" ? 0.45 : 0),
          )
        : fill("all", undefined, value)}
    </span>
  );
}

/** How far the research is; it opens onto the plan, the sources so far and Details. */
function ResearchWork({
  block,
  questions,
  sourceCount,
  onDetails,
}: {
  block: ResearchBlock;
  questions: readonly ResearchQuestion[];
  sourceCount: number;
  onDetails: Click;
}) {
  const { t } = useTranslation("chat");
  const at = block.mode === "deep" ? researchQuestionNumber(questions) : null;
  const sources = t("research.sourceCount", { count: sourceCount });
  return (
    <CommandCardWork
      label={t("workCard.showPlan")}
      count={at === null ? (sourceCount ? sources : "") : t("workCard.nOf", { n: at, count: questions.length })}
      steps={
        <>
          {questions.length ? (
            <CommandCardSteps
              label={t("research.plan")}
              steps={questions.map((question) => ({
                id: question.id,
                text: question.text,
                state: question.status === "pending" ? "ahead" : question.status,
                stateLabel: t(`research.planStatus.${question.status}`),
              }))}
            />
          ) : null}
          <div className="flex items-center justify-between pt-1 text-xs text-muted-foreground">
            <span className="tabular-nums" data-testid="research-sources-so-far">
              {sources}
            </span>
            <CommandCardButton quiet onClick={onDetails} className="-mr-3.5">
              {t("research.detailsButton")}
            </CommandCardButton>
          </div>
        </>
      }
    >
      {at === null ? (
        <ResearchBar block={block} questions={questions} />
      ) : (
        <CommandCardLine
          text={questions[at - 1].text}
          className="flex-1 font-serif text-sm text-foreground"
          testId="research-question"
        />
      )}
    </CommandCardWork>
  );
}

/** What is said of the report after its line: how it ended when it was not whole, or that it is being revised. */
function ReportNotice({ report, status }: { report: ResearchReport; status: ResearchCardStatus }) {
  const { t } = useTranslation("chat");
  if (status === "updating") return <CommandCardNotice>{`· ${researchStatusLabel("updating")}`}</CommandCardNotice>;
  if (status !== "partial" && status !== "stopped") return null;
  const reason = status === "partial" && report.exhaustedBy ? exhaustedLabel(report.exhaustedBy) : null;
  return (
    <CommandCardNotice tone="warning" title={reason ?? undefined} data-testid="research-flag">
      {`· ${t(`research.flag.${status}`)}`}
      {reason ? <span className="sr-only">{`: ${reason}`}</span> : null}
    </CommandCardNotice>
  );
}

/** The card from the research's start to its report: the same one, so the scene passes from one to the other. */
function ResearchWhole({
  block,
  title,
  sites,
  sourceCount,
  status,
  onStop,
  onOpen,
  onDownload,
  onDetails,
}: {
  block: ResearchBlock;
  title: string;
  sites: readonly string[];
  sourceCount: number;
  status: ResearchCardStatus;
  onStop: (() => void) | null;
  /** Opens the report in the canvas; null where there is no canvas. */
  onOpen: Click | null;
  /** Downloads the report's file; null when this render has no file to download. */
  onDownload: (() => void) | null;
  onDetails: Click;
}) {
  const { t } = useTranslation("chat");
  const { report } = block;
  const ready = report !== null;
  const opens = ready && onOpen !== null;
  const questions = researchQuestions(block);
  const at = researchQuestionNumber(questions);
  return (
    <CommandCardSurface
      entrance={!ready}
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(block.mode),
        title,
        status: researchStatusLabel(status),
      })}
      aria-busy={!ready}
      data-testid={ready ? "research-report-tile" : "research-card"}
      data-phase={ready ? undefined : "running"}
      data-stage={block.stage}
      data-status={status}
    >
      {opens ? (
        <button
          type="button"
          onClick={onOpen}
          aria-label={t("research.openReportAria", { title })}
          className={OPEN_SURFACE}
          data-testid="research-open-surface"
        />
      ) : null}
      <div className={cn("relative", opens && "pointer-events-none")}>
        <CommandCardScene className="border-b border-border/60">
          {(width) =>
            block.mode === "deep" ? (
              <DeepResearchScene
                width={width}
                title={title}
                questions={questions}
                sources={sourceCount}
                gist={report?.gist ?? ""}
                ready={ready}
              />
            ) : (
              <ResearchScene
                width={width}
                question={at === null ? title : questions[at - 1].text}
                sites={sites}
                gist={report?.gist ?? ""}
                ready={ready}
              />
            )
          }
        </CommandCardScene>
        <CommandCardBody
          working={!ready}
          head={
            <CommandCardHead
              icon={RESEARCH_MODE_ICONS[block.mode ?? "research"]}
              state={ready ? "over" : "work"}
              title={title}
              titleTestId="research-title"
              time={ready ? null : <ResearchTime block={block} />}
              line={report ? researchReportLine(block, report) : researchLiveLine(block)}
              lineTestId={ready ? "research-subline" : "research-line"}
              notice={report ? <ReportNotice report={report} status={status} /> : null}
              action={!ready && onStop ? <CommandCardStop label={t("research.stopAria")} onStop={onStop} /> : null}
            />
          }
          row={
            ready ? (
              <CommandCardActions
                testId="research-foot"
                icons={
                  <>
                    <CommandCardIconButton
                      icon={PanelRight}
                      label={t("research.detailsAria", { title })}
                      title={t("research.detailsButton")}
                      onClick={onDetails}
                      className="pointer-events-auto"
                    />
                    {onDownload ? (
                      <CommandCardIconButton
                        icon={Download}
                        label={t("artifact.download", { name: title })}
                        title={t("artifact.downloadShort")}
                        onClick={onDownload}
                        className="pointer-events-auto"
                      />
                    ) : null}
                  </>
                }
              >
                {opens ? <OpenCue>{t("research.openReport")}</OpenCue> : null}
              </CommandCardActions>
            ) : (
              <ResearchWork block={block} questions={questions} sourceCount={sourceCount} onDetails={onDetails} />
            )
          }
        />
      </div>
    </CommandCardSurface>
  );
}

/** A research that ended without a report: the head and what is left to do, without a scene. */
function ResearchEnded({
  block,
  phase,
  title,
  sourceCount,
  onOpenDraft,
  onDetails,
}: {
  block: ResearchBlock;
  phase: Exclude<ResearchCardPhase, "tile" | "running">;
  title: string;
  sourceCount: number;
  onOpenDraft: Click | null;
  onDetails: Click;
}) {
  const { t } = useTranslation("chat");
  const kept = phase === "stopped" && Boolean(block.documentPath);
  const openDraft = kept ? onOpenDraft : null;
  return (
    <CommandCardSurface
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(block.mode),
        title,
        status: researchStatusLabel(phase),
      })}
      data-testid="research-card"
      data-phase={phase}
      data-stage={block.stage}
    >
      {openDraft ? (
        <button
          type="button"
          onClick={openDraft}
          aria-label={t("research.openDraftAria", { title })}
          className={OPEN_SURFACE}
          data-testid="research-open-surface"
        />
      ) : null}
      <div className={cn("relative", openDraft && "pointer-events-none")}>
        <CommandCardBody
          working={false}
          head={
            <CommandCardHead
              icon={RESEARCH_MODE_ICONS[block.mode ?? "research"]}
              state="over"
              title={title}
              titleTestId="research-title"
              line={
                phase === "stopped"
                  ? t(kept ? "research.line.stoppedKept" : "research.line.stoppedNothing")
                  : t(`research.line.${phase}`)
              }
              lineTestId="research-line"
            />
          }
          row={
            <CommandCardActions
              testId="research-foot"
              note={!openDraft && sourceCount ? t("research.sourceCount", { count: sourceCount }) : null}
              icons={
                <CommandCardIconButton
                  icon={PanelRight}
                  label={t("research.detailsAria", { title })}
                  title={t("research.detailsButton")}
                  onClick={onDetails}
                  className="pointer-events-auto"
                />
              }
            >
              {openDraft ? <OpenCue secondary>{t("research.openDraft")}</OpenCue> : null}
            </CommandCardActions>
          }
        />
      </div>
    </CommandCardSurface>
  );
}

const REPORT_STATUS = { done: "done", partial: "partial", stopped: "stopped" } as const satisfies Record<
  ResearchReport["status"],
  ResearchCardStatus
>;

export function ResearchCard({
  block,
  run,
  message,
  onDownload,
  timeline,
}: {
  block: ResearchBlock;
  run: ResearchRunStatus;
  /** The answer this research is in: its turn in the conversation, and the report's stored file. */
  message?: MessageOut;
  /** The answer's file download; absent in a read-only render (a share). */
  onDownload?: (attachment: AttachmentOut, message: MessageOut) => void;
  /** The whole answer: its sources and its search / read steps. */
  timeline: RunTimeline | null;
}) {
  const { t } = useTranslation("chat");
  const compact = useIsMobile();
  const messageId = message?.id;
  const runs = useResearchRuns();
  const openCanvas = useCanvasOpener();
  const turn = messageId && runs ? runs.turnOf(messageId) : null;
  const dock = useSideDock();
  const [sheetOpen, setSheetOpen] = useState(false);
  const phase = researchCardPhase(block, run);
  const title = block.report?.title || block.title || turn?.previousTitle || t("research.newResearch");
  const path = block.report?.documentPath ?? block.documentPath;
  const openReport = useMemo<Click | null>(
    () => (path && openCanvas ? (event) => openCanvas(path, event.currentTarget) : null),
    [openCanvas, path],
  );
  const file = reportAttachment(message, path);
  const downloadReport = file && message && onDownload ? () => onDownload(file, message) : null;
  const found = timeline?.sources;
  const sources = useMemo(() => answerSources(found ? { sources: found } : null), [found]);
  const sites = useMemo(() => researchSites(sources), [sources]);
  const sourceCount = researchSourceCount(block, sources.length);
  // The details: docked beside the chat when the chat's side slot has room (it
  // holds them by this id), else the overlay sheet (local state).
  const dockId = `research-${messageId ?? "answer"}-${block.id}`;
  const held = dock?.openId === dockId;
  // Kept while the slot slides out after closing, so the panel leaves with its content.
  const lastHeld = useRef(false);
  if (dock && dock.openId !== null) lastHeld.current = held;
  const dockHost =
    dock?.canDock && dock.host && (held || (dock.openId === null && lastHeld.current)) ? dock.host : null;
  // Docked: open while the slot holds it (or slides out with it). Overlay: only
  // where it cannot dock — never for the frame before the slot is laid out.
  const detailsOpen = dockHost ? true : (held && !dock?.canDock) || sheetOpen;
  const openDetails = useCallback<Click>(
    (event) => {
      if (dock?.canDock) dock.open(dockId, event.currentTarget);
      else setSheetOpen(true);
    },
    [dock, dockId],
  );
  const setDetailsOpen = useCallback(
    (next: boolean) => {
      if (next) return;
      setSheetOpen(false);
      if (held) dock?.close(dockId);
    },
    [dock, dockId, held],
  );
  // A card that goes away (its conversation closed, its branch switched) gives the slot back.
  const closeOnUnmount = useRef(() => {});
  closeOnUnmount.current = () => {
    if (held) dock?.close(dockId);
  };
  useEffect(() => () => closeOnUnmount.current(), []);

  const ModeIcon = RESEARCH_MODE_ICONS[block.mode ?? "research"];
  let name: string;
  let body: ReactNode;
  if (phase === "tile" && turn?.supersededBy === "updated") {
    // A follow-up below revised this report: its tile there is the current one.
    name = "superseded";
    body = (
      <CommandCardSurface data-testid="research-superseded">
        <p className="flex items-start gap-2.5 px-4 py-3 text-[13px] leading-5 text-muted-foreground">
          <ModeIcon className="mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 [overflow-wrap:anywhere]">{t("research.earlierVersion", { title })}</span>
        </p>
      </CommandCardSurface>
    );
  } else if (phase === "tile" || phase === "running") {
    name = "card";
    const revised = phase === "running" ? turn?.followUp : turn?.supersededBy === "updating";
    body = (
      <ResearchWhole
        block={block}
        title={title}
        sites={sites}
        sourceCount={sourceCount}
        status={revised ? "updating" : block.report ? REPORT_STATUS[block.report.status] : "running"}
        onStop={runs?.onStop ?? null}
        onOpen={openReport}
        onDownload={downloadReport}
        onDetails={openDetails}
      />
    );
  } else {
    name = "ended";
    body = (
      <ResearchEnded
        block={block}
        phase={phase}
        title={title}
        sourceCount={sourceCount}
        onOpenDraft={openReport}
        onDetails={openDetails}
      />
    );
  }

  return (
    <>
      <CommandCardSwap name={name}>{body}</CommandCardSwap>
      <ResearchDetails
        open={detailsOpen}
        onOpenChange={setDetailsOpen}
        dockHost={dockHost}
        compact={compact}
        block={block}
        title={title}
        running={phase === "running"}
        timeline={timeline}
        runId={messageId ?? ""}
      />
    </>
  );
}
