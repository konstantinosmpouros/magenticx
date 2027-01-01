/**
 * Tell the bridge that the person has this workflow's page in front, so that their
 * phone stays quiet about its runs: what waits for an approval and what ended.
 * The rules are a chat's (`useSayOnScreen`).
 */
import { useMemo } from "react";

import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { isActiveRunStatus } from "@/features/workflows/lib/runStatus";
import { useSayOnScreen } from "@/shared/hooks/useSayOnScreen";
import { markWorkflowSeen } from "@/shared/lib/api";
import type { WorkflowRun } from "@/shared/lib/types";

/** When a run last stopped or ended; while it runs there is nothing to tell of it. */
const newsOf = (run: WorkflowRun | null | undefined) =>
  run && !isActiveRunStatus(run.status) ? `${run.id}:${run.status}:${run.updatedAt}` : "";

/** `run` is the one the page shows, `newest` the latest one, whose state its run picker shows. */
export function useWorkflowOnScreen(
  workflowId: string,
  run: WorkflowRun | null,
  newest: WorkflowRun | undefined,
): void {
  const userId = useWorkflowUserId();
  const say = useMemo(
    () => (userId && workflowId ? () => markWorkflowSeen(userId, workflowId) : null),
    [userId, workflowId],
  );
  useSayOnScreen(say, `${newsOf(run)}|${newsOf(newest)}`);
}
