/**
 * A research's finished report in the chat (plan 06 §5): what the working card
 * becomes once `RESEARCH_REPORT` arrives (it morphs through a shared
 * `layoutId`). On top the report's first page in small, then the mode's icon,
 * the title and "Research report" (or "Deep research report", by the run's
 * mode), the counts as chips (sources, questions, what is still open), and the
 * foot: Open report, Details, and a download when the answer has the file.
 *
 * The page is drawn from the event itself (title, gist, the plan's first
 * question), never fetched: it is there at once, in a share and offline. It is
 * decoration, so hidden from a screen reader; the details panel's Overview has
 * the gist in words.
 *
 * A `partial` report adds "· Partial" (the budget that ended it is the
 * subline's accessible text, its tooltip, and the panel's); a `stopped` one
 * (a hard limit) adds "· Stopped". A card a follow-up is revising reads
 * "Updating…".
 *
 * It is clicked whole: the card is one button ("Open report: <title>") laid
 * under its content, with Details and the download sibling buttons over it
 * (never a button inside a button). "Open report" in the foot is the visual
 * cue. Where there is no canvas (a share, the agent map) neither is there.
 */
import { useTranslation } from "react-i18next";
import type { MouseEvent } from "react";
import { Check, CircleHelp, Download, Globe } from "lucide-react";

import type { ResearchBlock, ResearchReport } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import {
  exhaustedLabel,
  RESEARCH_CARD_WIDTH,
  RESEARCH_MODE_ICONS,
  researchedQuestionCount,
  researchStatusLabel,
  researchModeLabel,
  type ResearchCardStatus,
} from "@/features/chat/lib/researchView";
import { CommandCardButton, CommandCardFooter, CommandCardSurface } from "./command_card/CommandCard";
import {
  CommandCardChip,
  CommandCardHead,
  CommandCardIconButton,
  CommandCardPreview,
} from "./command_card/CommandCardParts";
import { OPEN_SURFACE, OpenCue } from "./command_card/OpenSurface";

/** The report's first page in small, cut off by the band's edge like a page in a folder. */
function ReportPage({ title, gist, question }: { title: string; gist: string; question: string | null }) {
  const { t } = useTranslation("chat");
  return (
    <CommandCardPreview>
      <div className="absolute left-1/2 top-5 h-[200px] w-4/5 -translate-x-1/2 rounded-t-xl border-border/60 bg-background px-[22px] pt-[18px] shadow-[0_10px_30px_-10px_hsl(var(--scrim)/0.28)] transition-transform duration-200 ease-out dark:border dark:border-b-0 motion-reduce:transition-none motion-safe:group-hover/report:-translate-y-1">
        <p className="line-clamp-2 font-serif text-[19px] leading-[1.15] text-foreground">{title}</p>
        <p className="mb-1 mt-[11px] font-serif text-[13px] leading-5 text-foreground">{t("research.page.summary")}</p>
        {gist ? (
          // Three lines, so the page goes on to its findings as the real one does.
          <p className="line-clamp-3 text-[11px] leading-[17px] text-muted-foreground">{gist}</p>
        ) : (
          // A report ended by a hard limit has no gist: lines stand for its text.
          <span className="flex flex-col gap-2 pt-1">
            <span className="h-[2px] w-full rounded-full bg-muted-foreground/25" />
            <span className="h-[2px] w-full rounded-full bg-muted-foreground/25" />
            <span className="h-[2px] w-3/5 rounded-full bg-muted-foreground/25" />
          </span>
        )}
        {question ? (
          <>
            <p className="mb-1 mt-[9px] font-serif text-[13px] leading-5 text-foreground">
              {t("research.page.findings")}
            </p>
            <p className="text-[11px] leading-[17px] text-muted-foreground">{question}</p>
          </>
        ) : null}
      </div>
    </CommandCardPreview>
  );
}

export function ResearchReportTile({
  report,
  block,
  updating,
  onOpenReport,
  onDownload,
  onDetails,
}: {
  report: ResearchReport;
  /** The research it came from: its mode (Research or Deep research) and its plan. */
  block: Pick<ResearchBlock, "mode" | "plan">;
  /** A follow-up below is revising this report now. */
  updating: boolean;
  /** Opens the report in the canvas; null where there is no canvas (a share, the agent map). */
  onOpenReport: ((event: MouseEvent<HTMLElement>) => void) | null;
  /** Downloads the report's file; null when this render has no file to download. */
  onDownload: (() => void) | null;
  onDetails: (event: MouseEvent<HTMLElement>) => void;
}) {
  const { t } = useTranslation("chat");
  const { mode } = block;
  const status: ResearchCardStatus = updating
    ? "updating"
    : report.status === "done"
      ? "done"
      : report.status === "partial"
        ? "partial"
        : "stopped";
  const flag = status === "partial" || status === "stopped" ? t(`research.flag.${status}`) : null;
  const reason = status === "partial" && report.exhaustedBy ? exhaustedLabel(report.exhaustedBy) : null;
  const questions = researchedQuestionCount(block);
  const stillOpen = report.openQuestions.length;
  return (
    <CommandCardSurface
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", {
        mode: researchModeLabel(mode),
        title: report.title,
        status: researchStatusLabel(status),
      })}
      // Under the pointer the page rises a little: the card opens it.
      className={cn("relative", onOpenReport && "group/report")}
      data-testid="research-report-tile"
      data-status={status}
    >
      {onOpenReport ? (
        // The whole card opens the report: one button under the content (which
        // lets clicks through), the other actions siblings over it.
        <button
          type="button"
          onClick={onOpenReport}
          aria-label={t("research.openReportAria", { title: report.title })}
          className={OPEN_SURFACE}
          data-testid="research-open-surface"
        />
      ) : null}
      <div className={cn("relative", onOpenReport && "pointer-events-none")}>
        <ReportPage title={report.title} gist={report.gist} question={block.plan?.questions[0]?.text ?? null} />
        <div className="px-4 pb-3 pt-3.5">
          <CommandCardHead
            icon={RESEARCH_MODE_ICONS[mode ?? "research"]}
            title={report.title}
            titleTestId="research-title"
            subline={
              <p className="flex flex-wrap gap-x-1" data-testid="research-subline">
                {/* Its parts wrap between one another, never inside one, so the flag stays on screen. */}
                <span>{t(mode === "deep" ? "research.reportKind.deep" : "research.reportKind.research")}</span>
                {flag ? (
                  <span
                    className="whitespace-nowrap text-warning"
                    title={reason ?? undefined}
                    data-testid="research-flag"
                  >
                    {`· ${flag}`}
                    {reason ? <span className="sr-only">{`: ${reason}`}</span> : null}
                  </span>
                ) : null}
                {updating ? (
                  <span className="shimmer-text whitespace-nowrap motion-safe:animate-shimmer-text">
                    {`· ${researchStatusLabel("updating")}`}
                  </span>
                ) : null}
              </p>
            }
          />
          <div className="mt-3 flex flex-wrap gap-1.5" data-testid="research-chips">
            <CommandCardChip icon={Globe}>{t("research.sourceCount", { count: report.sourceCount })}</CommandCardChip>
            {questions ? (
              <CommandCardChip icon={Check}>{t("research.questionCount", { count: questions })}</CommandCardChip>
            ) : null}
            {stillOpen ? (
              <CommandCardChip icon={CircleHelp}>{t("research.stillOpen", { count: stillOpen })}</CommandCardChip>
            ) : null}
          </div>
        </div>
        <CommandCardFooter testId="research-foot">
          {onOpenReport ? <OpenCue>{t("research.openReport")}</OpenCue> : null}
          <CommandCardButton
            quiet
            onClick={onDetails}
            aria-label={t("research.detailsAria", { title: report.title })}
            className="pointer-events-auto h-8 px-2.5"
          >
            {t("research.detailsButton")}
          </CommandCardButton>
          {onDownload ? (
            <CommandCardIconButton
              icon={Download}
              label={t("artifact.download", { name: report.title })}
              title={t("artifact.downloadShort")}
              onClick={onDownload}
              className="pointer-events-auto ml-auto"
            />
          ) : null}
        </CommandCardFooter>
      </div>
    </CommandCardSurface>
  );
}
