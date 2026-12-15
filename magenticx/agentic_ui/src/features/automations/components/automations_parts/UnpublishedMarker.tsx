/**
 * The "Unpublished changes" marker after a published workflow's name on its
 * Automations row (plan 50): its draft has moved on since the live version,
 * so what runs is not what the builder shows. A word and a dot, never colour
 * alone; the tooltip says what to do about it. "Unpublished" on a phone,
 * where the name needs the width.
 *
 * Not `RowStatusChip`: the chip on the row's right is the last run's; this
 * is about the definition, so it rides with the name, quieter.
 */
import { useTranslation } from "react-i18next";

import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

export function UnpublishedMarker({ liveVersionNo }: { liveVersionNo: number | null }) {
  const { t } = useTranslation("automations");
  const tooltip = t("unpublished.tooltip", { version: liveVersionNo ?? "?" });
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          tabIndex={0}
          data-testid="workflow-unpublished-marker"
          aria-label={t("unpublished.label", { tooltip })}
          className="relative z-10 inline-flex flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-full text-[11px] font-medium leading-none text-warning focus-ring"
        >
          <span aria-hidden className="h-[5px] w-[5px] rounded-full bg-current" />
          <span aria-hidden className="max-sm:hidden">
            {t("unpublished.long")}
          </span>
          <span aria-hidden className="sm:hidden">
            {t("unpublished.short")}
          </span>
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">{tooltip}</TooltipContent>
    </Tooltip>
  );
}
