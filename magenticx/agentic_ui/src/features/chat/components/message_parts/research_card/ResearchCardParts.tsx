/**
 * What the two cards of a research (`ResearchPaper`, `ResearchBook`) have in
 * common: what they are given, the time, the word about a report that is not
 * whole, and the actions on it.
 */
import type { MouseEvent } from "react";
import { Download, PanelRight } from "lucide-react";
import { useTranslation } from "react-i18next";

import { formatAgentDuration } from "@/features/chat/lib/agentMap";
import { useResearchElapsed } from "@/features/chat/hooks/useResearchElapsed";
import {
  exhaustedLabel,
  researchStatusLabel,
  type ResearchCardStatus,
} from "@/features/chat/lib/researchView";
import type { ResearchBlock, ResearchReport } from "@/shared/lib/types";
import { CommandCardIconButton, CommandCardNotice } from "../command_card/CommandCardParts";
import { useCardOnScreen } from "../command_card/cardMotion";

type Click = (event: MouseEvent<HTMLElement>) => void;

/** A research from its start to its report, as either card shows it. */
export type ResearchWholeProps = {
  block: ResearchBlock;
  title: string;
  /** The hosts of its sources, in the order they were found. */
  sites: readonly string[];
  sourceCount: number;
  status: ResearchCardStatus;
  onStop: (() => void) | null;
  /** Opens the report in the canvas; null where there is no canvas. */
  onOpen: Click | null;
  /** Downloads the report's file; null when this render has no file to download. */
  onDownload: (() => void) | null;
  onDetails: Click;
};

/** The time it has worked: a component of its own, so only this renders again every second. */
export function ResearchTime({ block }: { block: ResearchBlock }) {
  const seconds = useResearchElapsed(block.counters, useCardOnScreen());
  return seconds ? <span data-testid="command-card-time">{formatAgentDuration(seconds * 1000)}</span> : null;
}

/** What is said of a report after what it holds: how it ended when it was not whole, or that it is being revised. */
export function ReportNotice({
  report,
  status,
  className,
}: {
  report: ResearchReport;
  status: ResearchCardStatus;
  /** Its colour on a ground that is not the theme's own: the book's cover is night in every theme. */
  className?: string;
}) {
  const { t } = useTranslation("chat");
  if (status === "updating") return <CommandCardNotice className={className}>{`· ${researchStatusLabel("updating")}`}</CommandCardNotice>;
  if (status !== "partial" && status !== "stopped") return null;
  const reason = status === "partial" && report.exhaustedBy ? exhaustedLabel(report.exhaustedBy) : null;
  return (
    <CommandCardNotice tone="warning" className={className} title={reason ?? undefined} data-testid="research-flag">
      {`· ${t(`research.flag.${status}`)}`}
      {reason ? <span className="sr-only">{`: ${reason}`}</span> : null}
    </CommandCardNotice>
  );
}

export function ResearchDetailsButton({ title, onDetails }: { title: string; onDetails: Click }) {
  const { t } = useTranslation("chat");
  return (
    <CommandCardIconButton
      icon={PanelRight}
      label={t("research.detailsAria", { title })}
      title={t("research.detailsButton")}
      onClick={onDetails}
    />
  );
}

export function ReportDownloadButton({ title, onDownload }: { title: string; onDownload: () => void }) {
  const { t } = useTranslation("chat");
  return (
    <CommandCardIconButton
      icon={Download}
      label={t("artifact.download", { name: title })}
      title={t("artifact.downloadShort")}
      onClick={onDownload}
    />
  );
}
