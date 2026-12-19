/**
 * What the draft changed since the live version — the user's own edits and
 * the Workflow builder agent's alike (the draft does not record who made
 * each one; the version history says who published each version). One view
 * for every place that shows it: the chat build card's details, the builder
 * header's "Changes" (the History panel's top section) and the History panel.
 *
 * A one-line count ("2 changes since version 4"), then the compact change
 * list (`WorkflowChangeList`, from the History panel's diff,
 * `compareWorkflowSpecs`: live before, the draft after). Steps that only
 * moved on the canvas are a quiet count, never a list of names. A workflow
 * never published has nothing to compare with, so it says so instead of
 * listing every step as "added".
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { WorkflowSpec } from "@/shared/lib/types";
import {
  changeCount,
  compareWorkflowSpecs,
  isEmptyWorkflowComparison,
} from "@/features/workflows/lib/workflowHistory";
import { WorkflowChangeList } from "./WorkflowChangeList";

const NOTE = "text-[12.5px] leading-5 text-muted-foreground";

export function WorkflowDraftChanges({
  draft,
  live,
  liveVersionNo,
}: {
  draft: WorkflowSpec;
  /** The live version's spec; null before the first Publish. */
  live: WorkflowSpec | null;
  liveVersionNo: number | null;
}) {
  const { t } = useTranslation("workflows");
  const comparison = useMemo(
    () => (live ? compareWorkflowSpecs(live, draft) : null),
    [draft, live],
  );

  if (!live || !comparison || liveVersionNo === null) {
    return (
      <p className={NOTE} data-testid="workflow-draft-changes-new">
        {t("draftChanges.neverPublished")}
      </p>
    );
  }
  if (isEmptyWorkflowComparison(comparison)) {
    return (
      <p className={NOTE} data-testid="workflow-draft-changes-none">
        {t("draftChanges.none", { n: liveVersionNo })}
      </p>
    );
  }
  const count = changeCount(comparison);
  return (
    <div className="space-y-2" data-testid="workflow-draft-changes">
      {/* Only steps moved: the list's one quiet layout line says it all. */}
      {count ? (
        <p className={NOTE}>{t("draftChanges.summary", { count, n: liveVersionNo })}</p>
      ) : null}
      <WorkflowChangeList comparison={comparison} />
    </div>
  );
}
