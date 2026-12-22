/**
 * One Deep research run in the chat (plan 06 §5, design A): not a stream of
 * tool steps but ONE compact row on the shared command-card shell — the
 * mode's icon, the title, and under it the single live step with a shimmer
 * ("Reading eur-lex.europa.eu…"), Details on
 * the right (and a small Stop while it runs), a thin progress bar along the
 * bottom edge. The plan, the log, the meters and the sources live in the
 * details sheet (`ResearchDetails`), never on the card. The card exists
 * only from the research's start (the plan started): the conversation
 * before it — questions, a plan proposal — is ordinary chat, so the card
 * comes in at the start.
 *
 * When the report arrives the row morphs (a shared `layoutId`) into the
 * report tile (`ResearchReportTile`). A run that ended without one stays the
 * same row with its own line and action: stopped ("Stopped · draft kept" with
 * Open draft when the file existed), failed, or it answered in chat (never a
 * failure).
 *
 * Its state is the answer's `ResearchBlock` (folded from the card events, so
 * it replays on reload) and the run's status; the conversation around it
 * (`ResearchRunsContext`) gives Stop and the follow-up state. The answer's
 * search and read steps are hidden under it (`TimelineSequence`) and shown by
 * the details sheet. Written from scratch: no ready-made component is a
 * research row; it uses the shared card shell and the sheet.
 */
import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent } from "react";
import { AnimatePresence, LayoutGroup, motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, CircleStop, MessageSquareText, Square, type LucideIcon } from "lucide-react";

import type { ResearchBlock, RunTimeline } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useCanvasOpener } from "@/features/chat/lib/canvasOpener";
import { useSideDock } from "@/shared/lib/sideDock";
import { useResearchRuns } from "@/features/chat/lib/researchContext";
import {
  RESEARCH_CARD_WIDTH,
  RESEARCH_MODE_ICONS,
  researchModeLabel,
  researchCardPhase,
  researchLiveLine,
  researchProgress,
  researchStatusLabel,
  type ResearchCardPhase,
  type ResearchCardStatus,
  type ResearchRunStatus,
} from "@/features/chat/lib/researchView";
import { CommandCardButton, CommandCardSurface } from "./command_card/CommandCard";
import { OPEN_SURFACE, OpenCue } from "./command_card/OpenSurface";
import { ResearchDetails } from "./ResearchDetails";
import { ResearchReportTile } from "./ResearchReportTile";

const MORPH = { duration: 0.36, ease: EASE_ENTER };

type RowPhase = Exclude<ResearchCardPhase, "tile">;

/** Each ended row's mark: an icon and its tone, beside words that say the same (never colour alone). */
const ENDED_MARK: Record<Exclude<RowPhase, "running">, { icon: LucideIcon; tone: string }> = {
  stopped: { icon: CircleStop, tone: "bg-muted text-muted-foreground" },
  failed: { icon: AlertTriangle, tone: "bg-destructive/10 text-destructive" },
  answered: { icon: MessageSquareText, tone: "bg-muted text-muted-foreground" },
};

const ICON_BUTTON =
  "touch-hit relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring";

/** The row's one line: cross-fades when it changes; shimmers while the research works. */
function LiveLine({ text, live }: { text: string; live: boolean }) {
  const reduce = useReducedMotion() ?? false;
  return (
    <span className="relative block h-[18px] overflow-hidden">
      <AnimatePresence mode="popLayout" initial={false}>
        <motion.span
          key={text}
          initial={reduce ? false : { opacity: 0, y: 4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduce ? undefined : { opacity: 0, y: -4 }}
          transition={{ duration: 0.22, ease: EASE_ENTER }}
          className={cn(
            "block truncate text-[12.5px] leading-[18px] text-muted-foreground",
            live && "shimmer-text motion-safe:animate-shimmer-text",
          )}
          data-testid="research-line"
        >
          {text}
        </motion.span>
      </AnimatePresence>
    </span>
  );
}

/** The compact row: running, and every way a research ends without a report. */
function ResearchRow({
  block,
  phase,
  title,
  updating,
  onStop,
  onOpenDraft,
  onDetails,
}: {
  block: ResearchBlock;
  phase: RowPhase;
  title: string;
  updating: boolean;
  onStop: (() => void) | null;
  onOpenDraft: ((event: MouseEvent<HTMLElement>) => void) | null;
  onDetails: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation("chat");
  const reduce = useReducedMotion() ?? false;
  const going = phase === "running";
  const kept = Boolean(block.documentPath);
  const openDraft = phase === "stopped" && kept ? onOpenDraft : null;
  const status: ResearchCardStatus =
    phase === "running" ? (updating ? "updating" : "running") : phase;
  const line =
    phase === "running"
      ? researchLiveLine(block)
      : phase === "stopped"
        ? t(kept ? "research.line.stoppedKept" : "research.line.stoppedNothing")
        : t(`research.line.${phase}`);
  const mark = going ? null : ENDED_MARK[phase];
  const Icon = mark?.icon ?? RESEARCH_MODE_ICONS[block.mode ?? "research"];
  return (
    <CommandCardSurface
      // The card appears when the research starts: it comes in then, and so does an ended row.
      entrance
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(block.mode),
        title,
        status: researchStatusLabel(status),
      })}
      aria-busy={phase === "running"}
      className={openDraft ? "relative" : undefined}
      data-testid="research-card"
      data-phase={phase}
      data-stage={block.stage}
    >
      {openDraft ? (
        // Stopped with a draft kept: the whole row opens it (Details stays its own button over it).
        <button
          type="button"
          onClick={openDraft}
          aria-label={t("research.openDraftAria", { title })}
          className={OPEN_SURFACE}
          data-testid="research-open-surface"
        />
      ) : null}
      <div className={cn("relative flex items-center gap-3 py-2.5 pl-3 pr-2", openDraft && "pointer-events-none")}>
        <span
          className={cn(
            "grid h-9 w-9 shrink-0 place-items-center rounded-xl",
            mark?.tone ?? "bg-primary/10 text-primary",
          )}
          aria-hidden
        >
          <Icon className="h-[18px] w-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium leading-5 text-foreground" data-testid="research-title">
            {title}
          </p>
          <LiveLine text={line} live={phase === "running"} />
        </div>
        {phase === "running" && onStop ? (
          <button type="button" onClick={onStop} className={ICON_BUTTON} aria-label={t("research.stopAria")}>
            <Square className="h-3.5 w-3.5" aria-hidden />
          </button>
        ) : null}
        {openDraft ? (
          <OpenCue quiet className="h-8 px-3">
            {t("research.openDraft")}
          </OpenCue>
        ) : null}
        <CommandCardButton
          quiet
          onClick={onDetails}
          className="pointer-events-auto h-8 px-3 text-primary hover:text-primary"
        >
          {t("research.detailsButton")}
        </CommandCardButton>
      </div>
      {going ? (
        <div
          className="h-0.5 overflow-hidden bg-border/40"
          role="progressbar"
          aria-label={t("research.progress")}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(researchProgress(block) * 100)}
        >
          <motion.div
            className="h-full w-full origin-left bg-primary"
            initial={false}
            animate={{ scaleX: researchProgress(block) }}
            transition={{ duration: reduce ? 0 : 0.4, ease: EASE_ENTER }}
          />
        </div>
      ) : null}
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
      <motion.p
        key="superseded"
        className="flex items-center gap-2 text-[13px] text-muted-foreground"
        data-testid="research-superseded"
      >
        <ModeIcon className="h-3.5 w-3.5" aria-hidden />
        {t("research.earlierVersion", { title })}
      </motion.p>
    );
  } else if (phase === "tile") {
    body = (
      <motion.div key="tile" layoutId={layoutId} transition={{ layout: MORPH }}>
        <ResearchReportTile
          report={block.report!}
          mode={block.mode}
          updating={turn?.supersededBy === "updating"}
          onOpenReport={openReport}
          onDetails={openDetails}
        />
      </motion.div>
    );
  } else {
    body = (
      <motion.div key="row" layoutId={layoutId} transition={{ layout: MORPH }}>
        <ResearchRow
          block={block}
          phase={phase}
          title={title}
          updating={Boolean(turn?.followUp)}
          onStop={runs?.onStop ?? null}
          onOpenDraft={openReport}
          onDetails={openDetails}
        />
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
