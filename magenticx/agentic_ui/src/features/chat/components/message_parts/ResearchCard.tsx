/**
 * One research in the chat (plan 06 §5), Research or Deep research: not a
 * stream of tool steps but ONE work card (`command_card/`). Each is what it
 * will be read as: Research a sheet of paper (`ResearchPaper`), Deep research a
 * book, its cover beside its contents (`ResearchBook`). Both keep their size and
 * places from the research's start to the report.
 *
 * While it works: the title, the time, how many sources, the one live step
 * ("Reading eur-lex.europa.eu…"), how far the plan is, and Stop. When the report
 * arrives the same card has Open report, Details, and a download when the
 * answer has the file. A `partial` report says "Partial" (the budget that ended
 * it is its accessible text and tooltip), a `stopped` one "Stopped", and one a
 * follow-up revises "Updating…". The log, the meters and the sources live in
 * the details panel (`ResearchDetails`), never on the card. It exists only from
 * the research's start (the plan started): the conversation before it is
 * ordinary chat.
 *
 * A run that ended without a report is one row with its own line and action:
 * stopped ("Stopped · draft kept" with Open draft when the file existed),
 * failed, or it answered in chat (never a failure). So is a report a later answer
 * revised.
 *
 * With a report (or a kept draft) the card is pressed anywhere. Where there is no
 * canvas (a share, the agent map) it is not.
 *
 * Its state is the answer's `ResearchBlock` (folded from the card events, so
 * it replays on reload) and the run's status; the conversation around it
 * (`ResearchRunsContext`) gives Stop and the follow-up state. The answer's
 * search and read steps are hidden under it (`TimelineSequence`) and shown by
 * the details panel.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import type { AttachmentOut, MessageOut, ResearchBlock, ResearchReport, RunTimeline } from "@/shared/lib/types";
import { useIsMobile } from "@/shared/hooks/use-mobile";
import { useCanvasOpener } from "@/features/chat/lib/canvasOpener";
import { useSideDock } from "@/shared/lib/sideDock";
import { useResearchRuns } from "@/features/chat/lib/researchContext";
import {
  answerSources,
  reportAttachment,
  RESEARCH_MODE_ICONS,
  researchModeLabel,
  researchCardPhase,
  researchSites,
  researchSourceCount,
  researchStatusLabel,
  type ResearchCardPhase,
  type ResearchCardStatus,
  type ResearchRunStatus,
} from "@/features/chat/lib/researchView";
import { CommandCardCue } from "./command_card/CommandCard";
import { CommandCardEnded, CommandCardSwap } from "./command_card/CommandCardParts";
import { ResearchBook } from "./research_card/ResearchBook";
import { ResearchDetailsButton } from "./research_card/ResearchCardParts";
import { ResearchPaper } from "./research_card/ResearchPaper";
import { ResearchDetails } from "./ResearchDetails";

type Click = (event: MouseEvent<HTMLElement>) => void;

/** A research that ended without a report: how, and what is left to open. */
function ResearchEnded({
  block,
  phase,
  title,
  onOpenDraft,
  onDetails,
}: {
  block: ResearchBlock;
  phase: Exclude<ResearchCardPhase, "tile" | "running">;
  title: string;
  onOpenDraft: Click | null;
  onDetails: Click;
}) {
  const { t } = useTranslation("chat");
  const kept = phase === "stopped" && Boolean(block.documentPath);
  const openDraft = kept ? onOpenDraft : null;
  return (
    <CommandCardEnded
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(block.mode),
        title,
        status: researchStatusLabel(phase),
      })}
      data-testid="research-card"
      data-phase={phase}
      data-stage={block.stage}
      icon={RESEARCH_MODE_ICONS[block.mode ?? "research"]}
      title={title}
      titleTestId="research-title"
      line={
        phase === "stopped"
          ? t(kept ? "research.line.stoppedKept" : "research.line.stoppedNothing")
          : t(`research.line.${phase}`)
      }
      lineTestId="research-line"
      tone={phase === "failed" ? "destructive" : "quiet"}
      press={
        openDraft
          ? { label: t("research.openDraftAria", { title }), onPress: openDraft, testId: "research-open-surface" }
          : null
      }
      action={
        <span className="flex shrink-0 items-center gap-1">
          <ResearchDetailsButton title={title} onDetails={onDetails} />
          {openDraft ? <CommandCardCue look="secondary">{t("research.openDraft")}</CommandCardCue> : null}
        </span>
      }
    />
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

  const Whole = block.mode === "deep" ? ResearchBook : ResearchPaper;
  let name: string;
  let body: ReactNode;
  if (phase === "tile" && turn?.supersededBy === "updated") {
    // A follow-up below revised this report: its tile there is the current one.
    name = "superseded";
    body = (
      <CommandCardEnded
        data-testid="research-superseded"
        icon={RESEARCH_MODE_ICONS[block.mode ?? "research"]}
        title={title}
        line={t("research.earlierLine")}
      />
    );
  } else if (phase === "tile" || phase === "running") {
    name = "card";
    const revised = phase === "running" ? turn?.followUp : turn?.supersededBy === "updating";
    body = (
      <Whole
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
