/** What the surface of a research's card gets, the same for both cards: its name, its state and how it opens. */
import { useTranslation } from "react-i18next";

import { researchModeLabel, researchStatusLabel } from "@/features/chat/lib/researchView";
import type { CommandCardPress } from "../command_card/CommandCard";
import type { ResearchWholeProps } from "./ResearchCardParts";

/** The card's name, state and marks, the same for both. */
export function useResearchFrame({ block, title, status }: Pick<ResearchWholeProps, "block" | "title" | "status">) {
  const { t } = useTranslation("chat");
  const ready = block.report !== null;
  return {
    entrance: !ready,
    "aria-label": t("research.ariaCard", {
      mode: researchModeLabel(block.mode),
      title,
      status: researchStatusLabel(status),
    }),
    "aria-busy": !ready,
    "data-testid": ready ? "research-report-tile" : "research-card",
    "data-phase": ready ? undefined : "running",
    "data-stage": block.stage,
    "data-status": status,
  };
}

/** The card opens its report, once there is one and a canvas to open it in. */
export function useReportPress({ block, title, onOpen }: Pick<ResearchWholeProps, "block" | "title" | "onOpen">): CommandCardPress | null {
  const { t } = useTranslation("chat");
  return block.report && onOpen
    ? { label: t("research.openReportAria", { title }), onPress: onOpen, testId: "research-open-surface" }
    : null;
}
