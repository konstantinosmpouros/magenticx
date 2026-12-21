/**
 * Deep research's report tile (plan 06 §5): what the research card becomes
 * once `RESEARCH_REPORT` arrives, on the same command-card shell (the card
 * morphs into it through a shared `layoutId`). The title, the report's gist,
 * "12 sources · 9 cited" beside the sites it read, the open questions
 * (collapsed), and Open report — which opens the report in the canvas, the
 * way a presented `.md` opens — then Details.
 *
 * A `partial` report says which budget ended the gathering ("Source budget
 * reached"); a `stopped` one (a hard limit) says the draft was kept. A tile a
 * follow-up is revising reads "Updating…". Written from scratch on the shared
 * card parts: no ready-made component is a report tile.
 */
import { useTranslation } from "react-i18next";
import type { MouseEvent } from "react";
import { AlertTriangle, ChevronDown, FileText, PanelRightOpen } from "lucide-react";

import type { ResearchBlock, ResearchReport, RunTimeline } from "@/shared/lib/types";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import {
  answerSources,
  exhaustedLabel,
  reportCountsLabel,
  RESEARCH_CARD_WIDTH,
  researchStatusLabel,
  sourceSites,
  templateLabel,
  type ResearchCardStatus,
} from "@/features/chat/lib/researchView";
import {
  CommandCardButton,
  CommandCardFooter,
  CommandCardHeading,
  CommandCardSurface,
} from "./command_card/CommandCard";
import { ResearchKicker, ResearchStatusBadge, SiteStack } from "./ResearchParts";

export function ResearchReportTile({
  block,
  report,
  timeline,
  updating,
  onOpenReport,
  onDetails,
}: {
  block: ResearchBlock;
  report: ResearchReport;
  timeline: RunTimeline | null;
  /** A follow-up below is revising this report now. */
  updating: boolean;
  /** Opens the report in the canvas; null where there is no canvas (a share, the agent map). */
  onOpenReport: ((event: MouseEvent<HTMLElement>) => void) | null;
  onDetails: () => void;
}) {
  const { t } = useTranslation("chat");
  const status: ResearchCardStatus = updating
    ? "updating"
    : report.status === "done"
      ? "done"
      : report.status === "partial"
        ? "partial"
        : "stopped";
  const { sites, more } = sourceSites(answerSources(timeline));
  const exhausted = report.exhaustedBy ?? block.exhaustedBy;
  const reason =
    report.status === "stopped"
      ? t("research.stoppedKept")
      : report.status === "partial" && exhausted
        ? exhaustedLabel(exhausted)
        : null;
  return (
    <CommandCardSurface
      width={RESEARCH_CARD_WIDTH}
      aria-label={t("research.ariaCard", { title: report.title, status: researchStatusLabel(status) })}
      data-testid="research-report-tile"
      data-status={report.status}
    >
      <div className="px-4 pb-3 pt-3.5">
        <ResearchKicker />
        <CommandCardHeading
          title={report.title}
          caption={
            <span className="inline-flex items-center gap-1.5">
              <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden />
              {templateLabel(report.template)}
            </span>
          }
          status={<ResearchStatusBadge status={status} testId="research-status" />}
        />
        {report.gist ? (
          <p className="mt-2.5 line-clamp-4 text-[13px] leading-[1.55] text-foreground/90" data-testid="research-gist">
            {report.gist}
          </p>
        ) : null}
        {reason ? (
          <p
            className="mt-2.5 flex items-start gap-1.5 text-[12.5px] leading-5 text-warning"
            data-testid="research-exhausted"
          >
            <AlertTriangle className="mt-[3px] h-3.5 w-3.5 shrink-0" aria-hidden />
            <span className="min-w-0">{reason}</span>
          </p>
        ) : null}
        <p className="mt-2.5 flex flex-wrap items-center gap-2 text-[12px] tabular-nums text-muted-foreground">
          <SiteStack sites={sites} more={more} />
          <span data-testid="research-counts">{reportCountsLabel(report)}</span>
        </p>
        {report.openQuestions.length ? (
          <Collapsible className="mt-2.5" data-testid="research-open-questions">
            <CollapsibleTrigger className="group/open touch-hit relative flex items-center gap-1 rounded-md text-[12.5px] font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring">
              {t("research.openQuestions", { count: report.openQuestions.length })}
              <ChevronDown
                className="h-3.5 w-3.5 transition-transform duration-200 ease-out group-data-[state=open]/open:rotate-180 motion-reduce:transition-none"
                aria-hidden
              />
            </CollapsibleTrigger>
            <CollapsibleContent className="outline-none">
              <ul className="mt-1.5 space-y-1 border-l-2 border-border/70 pl-3 text-[12.5px] leading-5 text-muted-foreground">
                {report.openQuestions.map((question, index) => (
                  <li key={index}>{question}</li>
                ))}
              </ul>
            </CollapsibleContent>
          </Collapsible>
        ) : null}
      </div>
      <CommandCardFooter testId="research-card-footer">
        {onOpenReport ? (
          <CommandCardButton onClick={onOpenReport} className="touch-hit relative">
            {t("research.openReport")}
          </CommandCardButton>
        ) : null}
        <CommandCardButton quiet onClick={onDetails} className="touch-hit relative gap-1.5">
          <PanelRightOpen className="h-3.5 w-3.5" aria-hidden /> {t("research.detailsButton")}
        </CommandCardButton>
      </CommandCardFooter>
    </CommandCardSurface>
  );
}
