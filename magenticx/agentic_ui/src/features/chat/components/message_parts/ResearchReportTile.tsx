/**
 * Deep research's report, as a document tile (plan 06 §5, design 1): what the
 * research row becomes once `RESEARCH_REPORT` arrives (it morphs through a
 * shared `layoutId`). A small page thumbnail, the title, "Research report ·
 * 18 sources" (or "Deep research report", by the run's mode), then Open — the report opens in the canvas,
 * the way a presented `.md` does — and Details. The gist, the counts and the
 * open questions are the details sheet's Overview, not the card's.
 *
 * A `partial` report adds "· Partial" (the budget that ended it is the
 * subline's accessible text, its tooltip, and the sheet's); a `stopped` one
 * (a hard limit) adds "· Stopped". A tile a follow-up is revising reads
 * "Updating…".
 *
 * It reads as one of the chat's files: the thumbnail wears the presented
 * file tile's preview box (`ArtifactCard`: rounded, hairline border, muted
 * wash), and like that tile it is clicked whole: the tile is one button
 * ("Open report: <title>") laid under its content, with Details a sibling
 * button over it (never a button inside a button), so the tile is one tab
 * stop and Details another. Open stays on the row as the visual cue. Built on
 * the command-card shell the running row morphs from.
 */
import { useTranslation } from "react-i18next";
import type { MouseEvent } from "react";
import { PanelRightOpen } from "lucide-react";

import type { ResearchMode, ResearchReport } from "@/shared/lib/types";
import {
  exhaustedLabel,
  RESEARCH_CARD_WIDTH,
  researchStatusLabel,
  researchModeLabel,
  type ResearchCardStatus,
} from "@/features/chat/lib/researchView";
import { CommandCardSurface } from "./command_card/CommandCard";
import { OPEN_SURFACE, OpenCue } from "./command_card/OpenSurface";

/** A page in miniature: an accent title stroke over three muted lines. */
function DocumentThumb() {
  return (
    <span
      aria-hidden
      className="flex h-14 w-11 shrink-0 flex-col gap-[5px] rounded-lg border border-border/60 bg-background px-2 pt-2.5 shadow-[0_1px_2px_hsl(var(--foreground)/0.06)]"
    >
      <span className="h-[3px] w-5 rounded-full bg-primary" />
      <span className="h-[2px] w-full rounded-full bg-muted-foreground/25" />
      <span className="h-[2px] w-full rounded-full bg-muted-foreground/25" />
      <span className="h-[2px] w-3/5 rounded-full bg-muted-foreground/25" />
    </span>
  );
}

export function ResearchReportTile({
  report,
  mode,
  updating,
  onOpenReport,
  onDetails,
}: {
  report: ResearchReport;
  /** The mode the research ran in (its command): Research or Deep research. */
  mode: ResearchMode | null;
  /** A follow-up below is revising this report now. */
  updating: boolean;
  /** Opens the report in the canvas; null where there is no canvas (a share, the agent map). */
  onOpenReport: ((event: MouseEvent<HTMLElement>) => void) | null;
  onDetails: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation("chat");
  const status: ResearchCardStatus = updating
    ? "updating"
    : report.status === "done"
      ? "done"
      : report.status === "partial"
        ? "partial"
        : "stopped";
  const flag = status === "partial" || status === "stopped" ? t(`research.flag.${status}`) : null;
  const reason = status === "partial" && report.exhaustedBy ? exhaustedLabel(report.exhaustedBy) : null;
  return (
    <CommandCardSurface
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(mode),
        title: report.title,
        status: researchStatusLabel(status),
      })}
      className="relative"
      data-testid="research-report-tile"
      data-status={status}
    >
      {onOpenReport ? (
        // The whole tile opens the report: one button under the content
        // (which lets clicks through), Details a sibling over it.
        <button
          type="button"
          onClick={onOpenReport}
          aria-label={t("research.openReportAria", { title: report.title })}
          className={OPEN_SURFACE}
          data-testid="research-open-surface"
        />
      ) : null}
      <div className="pointer-events-none relative flex items-center gap-3 py-2.5 pl-2.5 pr-2">
        <DocumentThumb />
        <div className="min-w-0 flex-1">
          <p className="line-clamp-2 text-[14px] font-medium leading-5 text-foreground" data-testid="research-title">
            {report.title}
          </p>
          <p
            className="mt-0.5 flex flex-wrap gap-x-1 text-[12px] leading-[18px] text-muted-foreground"
            data-testid="research-subline"
          >
            {/* Its parts wrap between one another, never inside one, so the flag stays on screen. */}
            <span className="whitespace-nowrap">{t(mode === "deep" ? "research.reportKind.deep" : "research.reportKind.research")}</span>
            <span className="whitespace-nowrap tabular-nums">{`· ${t("research.sourceCount", { count: report.sourceCount })}`}</span>
            {flag ? (
              <span className="whitespace-nowrap text-warning" title={reason ?? undefined} data-testid="research-flag">
                {`· ${flag}`}
                {reason ? <span className="sr-only">{`: ${reason}`}</span> : null}
              </span>
            ) : null}
            {updating ? (
              <span className="whitespace-nowrap shimmer-text motion-safe:animate-shimmer-text">
                {`· ${researchStatusLabel("updating")}`}
              </span>
            ) : null}
          </p>
        </div>
        {onOpenReport ? <OpenCue className="h-8 px-3.5">{t("research.open")}</OpenCue> : null}
        <button
          type="button"
          onClick={onDetails}
          aria-label={t("research.detailsAria", { title: report.title })}
          className="touch-hit pointer-events-auto relative inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
        >
          <PanelRightOpen className="h-4 w-4" aria-hidden />
        </button>
      </div>
    </CommandCardSurface>
  );
}
