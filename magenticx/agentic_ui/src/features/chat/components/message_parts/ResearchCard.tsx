/**
 * One research run in the chat (plan 06 §5): not a stream of tool steps but ONE
 * card. While it works: the mode's icon, the title, "Research · 1 min 4 s" and
 * Stop; a bar with one piece per question of the plan; the questions with their
 * state, and under the active one the single live step with a shimmer
 * ("Reading eur-lex.europa.eu…"); at the foot the sources so far and Details.
 * With no question active (the report is being written) the live step stands
 * under the list, and with no plan (a follow-up) alone under one continuous bar.
 * The log, the meters and the sources live in the details panel
 * (`ResearchDetails`), never on the card. The card exists only from the
 * research's start (the plan started): the conversation before it — questions,
 * a plan proposal — is ordinary chat, so the card comes in at the start.
 *
 * When the report arrives the card morphs (a shared `layoutId`) into the
 * finished one (`ResearchReportTile`). A run that ended without a report keeps
 * the shell, compact, with its own line and action: stopped ("Stopped · draft
 * kept" with Open draft when the file existed), failed, or it answered in chat
 * (never a failure). A report a later answer revised is one quiet line.
 *
 * Its state is the answer's `ResearchBlock` (folded from the card events, so
 * it replays on reload) and the run's status; the conversation around it
 * (`ResearchRunsContext`) gives Stop and the follow-up state. The answer's
 * search and read steps are hidden under it (`TimelineSequence`) and shown by
 * the details panel. It is built from the shared parts of a command's card
 * (`command_card/`).
 */
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, CircleStop, Globe, MessageSquareText, PenLine, Square, type LucideIcon } from "lucide-react";

import type { AttachmentOut, MessageOut, ResearchBlock, RunTimeline } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useCanvasOpener } from "@/features/chat/lib/canvasOpener";
import { useSideDock } from "@/shared/lib/sideDock";
import { useResearchElapsed } from "@/features/chat/hooks/useResearchElapsed";
import { useResearchRuns } from "@/features/chat/lib/researchContext";
import {
  answerSources,
  planProgressLabel,
  reportAttachment,
  RESEARCH_CARD_WIDTH,
  RESEARCH_MODE_ICONS,
  researchModeLabel,
  researchCardPhase,
  researchElapsedLabel,
  researchLiveLine,
  researchProgress,
  researchQuestions,
  researchSegments,
  researchSourceCount,
  researchStatusLabel,
  type ResearchCardPhase,
  type ResearchRunStatus,
} from "@/features/chat/lib/researchView";
import { CommandCardButton, CommandCardFooter, CommandCardSurface } from "./command_card/CommandCard";
import {
  CommandCardChip,
  CommandCardHead,
  CommandCardIconButton,
  CommandCardProgress,
  CommandCardSteps,
  type CommandCardIconTone,
} from "./command_card/CommandCardParts";
import { OPEN_SURFACE, OpenCue } from "./command_card/OpenSurface";
import { ResearchDetails } from "./ResearchDetails";
import { ResearchReportTile } from "./ResearchReportTile";

type EndedPhase = Exclude<ResearchCardPhase, "tile" | "running">;

/** Each ending's mark: an icon and its tone, beside words that say the same (never colour alone). */
const ENDED_MARK: Record<EndedPhase, { icon: LucideIcon; tone: CommandCardIconTone }> = {
  stopped: { icon: CircleStop, tone: "muted" },
  failed: { icon: AlertTriangle, tone: "destructive" },
  answered: { icon: MessageSquareText, tone: "muted" },
};

/** The one live step: one line of a fixed height that cross-fades when it changes and shimmers. */
function LiveLine({ block }: { block: ResearchBlock }) {
  const reduce = useReducedMotion() ?? false;
  const text = researchLiveLine(block);
  const Icon = block.stage === "writing" ? PenLine : Globe;
  return (
    <span className="flex items-center gap-1.5 text-muted-foreground">
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="relative block h-[18px] min-w-0 flex-1 overflow-hidden">
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={text}
            initial={reduce ? false : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={reduce ? undefined : { opacity: 0, y: -4 }}
            transition={{ duration: 0.22, ease: EASE_ENTER }}
            className="shimmer-text block truncate text-[12px] leading-[18px] motion-safe:animate-shimmer-text"
            data-testid="research-line"
          >
            {text}
          </motion.span>
        </AnimatePresence>
      </span>
    </span>
  );
}

/** "Research · 1 min 4 s": a component of its own, so only this line renders again every second. */
function WorkingSubline({ block }: { block: ResearchBlock }) {
  const elapsed = researchElapsedLabel(useResearchElapsed(block.counters));
  return (
    <p className="truncate tabular-nums" data-testid="research-subline">
      {researchModeLabel(block.mode)}
      {elapsed ? ` · ${elapsed}` : null}
    </p>
  );
}

/** The card while the research works. */
function ResearchWorking({
  block,
  title,
  sourceCount,
  updating,
  onStop,
  onDetails,
}: {
  block: ResearchBlock;
  title: string;
  sourceCount: number;
  /** A follow-up: it revises the report above. */
  updating: boolean;
  onStop: (() => void) | null;
  onDetails: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation("chat");
  const questions = researchQuestions(block);
  return (
    <CommandCardSurface
      // The card appears when the research starts: it comes in then.
      entrance
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(block.mode),
        title,
        status: researchStatusLabel(updating ? "updating" : "running"),
      })}
      aria-busy
      data-testid="research-card"
      data-phase="running"
      data-stage={block.stage}
    >
      <div className="px-4 pb-3 pt-4">
        <CommandCardHead
          icon={RESEARCH_MODE_ICONS[block.mode ?? "research"]}
          title={title}
          titleTestId="research-title"
          subline={<WorkingSubline block={block} />}
          action={
            onStop ? (
              <CommandCardIconButton
                icon={Square}
                iconClassName="h-3.5 w-3.5"
                label={t("research.stopAria")}
                onClick={onStop}
              />
            ) : null
          }
        />
        <div className="mb-2.5 mt-3.5">
          <CommandCardProgress
            label={t("research.progress")}
            value={researchProgress(block)}
            valueText={planProgressLabel({ plan: { questions, note: null } }) ?? undefined}
            segments={researchSegments(questions)}
          />
        </div>
        <CommandCardSteps
          label={t("research.plan")}
          steps={questions.map((question) => ({
            id: question.id,
            text: question.text,
            state: question.status === "pending" ? "ahead" : question.status,
            stateLabel: t(`research.planStatus.${question.status}`),
          }))}
          live={<LiveLine block={block} />}
        />
      </div>
      <CommandCardFooter testId="research-foot">
        <CommandCardChip icon={Globe} testId="research-sources-so-far">
          {t("research.sourcesSoFar", { count: sourceCount })}
        </CommandCardChip>
        <CommandCardButton quiet onClick={onDetails} className="ml-auto h-8 px-2.5">
          {t("research.detailsButton")}
        </CommandCardButton>
      </CommandCardFooter>
    </CommandCardSurface>
  );
}

/** The compact card of a research that ended without a report. */
function ResearchEnded({
  block,
  phase,
  title,
  sourceCount,
  onOpenDraft,
  onDetails,
}: {
  block: ResearchBlock;
  phase: EndedPhase;
  title: string;
  sourceCount: number;
  onOpenDraft: ((event: MouseEvent<HTMLElement>) => void) | null;
  onDetails: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation("chat");
  const kept = phase === "stopped" && Boolean(block.documentPath);
  const openDraft = kept ? onOpenDraft : null;
  const line =
    phase === "stopped"
      ? t(kept ? "research.line.stoppedKept" : "research.line.stoppedNothing")
      : t(`research.line.${phase}`);
  const mark = ENDED_MARK[phase];
  return (
    <CommandCardSurface
      entrance
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(block.mode),
        title,
        status: researchStatusLabel(phase),
      })}
      className="relative"
      data-testid="research-card"
      data-phase={phase}
      data-stage={block.stage}
    >
      {openDraft ? (
        // Stopped with a draft kept: the whole card opens it (Details stays its own button over it).
        <button
          type="button"
          onClick={openDraft}
          aria-label={t("research.openDraftAria", { title })}
          className={OPEN_SURFACE}
          data-testid="research-open-surface"
        />
      ) : null}
      <div className={cn("relative", openDraft && "pointer-events-none")}>
        <div className="px-4 py-3">
          <CommandCardHead
            icon={mark.icon}
            tone={mark.tone}
            title={title}
            titleTestId="research-title"
            subline={<p data-testid="research-line">{line}</p>}
          />
        </div>
        <CommandCardFooter testId="research-foot">
          {openDraft ? <OpenCue secondary>{t("research.openDraft")}</OpenCue> : null}
          {!openDraft && sourceCount ? (
            <CommandCardChip icon={Globe}>{t("research.sourceCount", { count: sourceCount })}</CommandCardChip>
          ) : null}
          <CommandCardButton
            quiet
            onClick={onDetails}
            className={cn("pointer-events-auto h-8 px-2.5", !openDraft && "ml-auto")}
          >
            {t("research.detailsButton")}
          </CommandCardButton>
        </CommandCardFooter>
      </div>
    </CommandCardSurface>
  );
}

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
  const reduce = useReducedMotion() ?? false;
  const messageId = message?.id;
  const runs = useResearchRuns();
  const openCanvas = useCanvasOpener();
  const turn = messageId && runs ? runs.turnOf(messageId) : null;
  const dock = useSideDock();
  const [sheetOpen, setSheetOpen] = useState(false);
  const phase = researchCardPhase(block, run);
  const title = block.report?.title || block.title || turn?.previousTitle || t("research.newResearch");
  const path = block.report?.documentPath ?? block.documentPath;
  const openReport = useMemo(
    () =>
      path && openCanvas ? (event: MouseEvent<HTMLElement>) => openCanvas(path, event.currentTarget) : null,
    [openCanvas, path],
  );
  const file = reportAttachment(message, path);
  const downloadReport = file && message && onDownload ? () => onDownload(file, message) : null;
  const sourceCount = researchSourceCount(block, answerSources(timeline).length);
  const morph = { layout: { duration: reduce ? 0 : 0.36, ease: EASE_ENTER } };
  const layoutId = `research-${messageId ?? "answer"}-${block.id}`;
  // The details: docked beside the chat when the chat's side slot has room (it
  // holds them by this id), else the overlay sheet (local state).
  const dockId = layoutId;
  const held = dock?.openId === dockId;
  // Kept while the slot slides out after closing, so the panel leaves with its content.
  const lastHeld = useRef(false);
  if (dock && dock.openId !== null) lastHeld.current = held;
  const dockHost =
    dock?.canDock && dock.host && (held || (dock.openId === null && lastHeld.current)) ? dock.host : null;
  // Docked: open while the slot holds it (or slides out with it). Overlay: only
  // where it cannot dock — never for the frame before the slot is laid out.
  const detailsOpen = dockHost ? true : (held && !dock?.canDock) || sheetOpen;
  const openDetails = useCallback(
    (event: MouseEvent<HTMLElement>) => {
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
  let body;
  if (phase === "tile" && turn?.supersededBy === "updated") {
    // A follow-up below revised this report: its tile there is the current one.
    body = (
      <motion.div key="superseded">
        <CommandCardSurface width={RESEARCH_CARD_WIDTH} data-testid="research-superseded">
          <p className="flex items-start gap-2.5 px-4 py-3 text-[13px] leading-5 text-muted-foreground">
            <ModeIcon className="mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 [overflow-wrap:anywhere]">{t("research.earlierVersion", { title })}</span>
          </p>
        </CommandCardSurface>
      </motion.div>
    );
  } else if (phase === "tile") {
    body = (
      <motion.div key="tile" layoutId={layoutId} transition={morph}>
        <ResearchReportTile
          report={block.report!}
          block={block}
          updating={turn?.supersededBy === "updating"}
          onOpenReport={openReport}
          onDownload={downloadReport}
          onDetails={openDetails}
        />
      </motion.div>
    );
  } else {
    body = (
      <motion.div key="card" layoutId={layoutId} transition={morph}>
        {phase === "running" ? (
          <ResearchWorking
            block={block}
            title={title}
            sourceCount={sourceCount}
            updating={Boolean(turn?.followUp)}
            onStop={runs?.onStop ?? null}
            onDetails={openDetails}
          />
        ) : (
          <ResearchEnded
            block={block}
            phase={phase}
            title={title}
            sourceCount={sourceCount}
            onOpenDraft={openReport}
            onDetails={openDetails}
          />
        )}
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
        dockHost={dockHost}
        compact={compact}
        block={block}
        title={title}
        running={phase === "running"}
        timeline={timeline}
        runId={messageId ?? ""}
      />
    </LayoutGroup>
  );
}
