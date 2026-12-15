import { i18n } from "@/shared/lib/i18n";
import { useCallback } from "react";

import { getWorkflow, startWorkflowRun, startWorkflowTestRun } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import type { WorkflowQuickRunResult } from "@/shared/lib/types";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { needsRunInputs } from "@/features/workflows/lib/inputs";
import { liveRunMessage } from "@/features/workflows/lib/runStatus";
import { testRunErrorOf } from "@/features/workflows/lib/testRun";

/**
 * "Run now" from outside the workflow view (the Automations page's workflow
 * cards). The list holds summaries without a spec, so the workflow is read
 * first: with no required inputs a run starts straight away with none
 * (`{ started: true, runId }`); otherwise — or when the spec cannot be read —
 * nothing starts (`{ started: false }`) and the caller opens the workflow
 * view, whose Run dialog asks for them.
 *
 * A workflow never published has no live version: Run starts a **test run**
 * of its draft instead (plan 50 D2), labelled "Test" wherever it shows.
 *
 * Every failure rejects with a plain `Error` whose message can be shown as is
 * (a 409 — a run already in progress — included).
 */
export function useWorkflowQuickRun(): (workflowId: string) => Promise<WorkflowQuickRunResult> {
  const userId = useWorkflowUserId();
  return useCallback(
    async (workflowId: string): Promise<WorkflowQuickRunResult> => {
      if (!userId) throw new Error(i18n.t("workflows:errors.signInToRun"));
      const workflow = await getWorkflow(userId, workflowId);
      // Never published: the draft runs as a test (D2).
      if (workflow.liveVersionNo === null) {
        if (!workflow.draft || needsRunInputs(workflow.draft.inputs)) return { started: false };
        try {
          const runId = await startWorkflowTestRun(userId, workflowId, { inputs: {} });
          return { started: true, runId };
        } catch (err) {
          throw new Error(testRunErrorOf(err).message);
        }
      }
      if (!workflow.spec || needsRunInputs(workflow.spec.inputs)) return { started: false };
      try {
        const runId = await startWorkflowRun(userId, workflowId, {});
        return { started: true, runId };
      } catch (err) {
        if (err instanceof ApiError && err.status === 409)
          throw new Error(err.detail || liveRunMessage());
        throw new Error(
          err instanceof Error && err.message ? err.message : i18n.t("workflows:errors.runStart"),
        );
      }
    },
    [userId],
  );
}
