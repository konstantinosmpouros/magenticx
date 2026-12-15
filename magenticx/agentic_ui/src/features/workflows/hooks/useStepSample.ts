import { i18n } from "@/shared/lib/i18n";
import { useCallback, useEffect, useState } from "react";

import { getWorkflowRunDetail, listWorkflowRuns } from "@/shared/lib/api";
import type { WorkflowStepSample } from "@/shared/lib/types";
import { useWorkflowRun } from "@/features/workflows/hooks/useWorkflowRun";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { latestExecution } from "@/features/workflows/lib/graph";
import { reduceRunEvents } from "@/features/workflows/lib/runReducer";
import { isLiveRunStatus } from "@/features/workflows/lib/runStatus";

/** How many of the newest runs are read looking for a step's last output. */
const SAMPLE_RUNS = 5;

/**
 * The step's newest execution among the workflow's newest runs (live or test,
 * finished ones only), or null when none of them ran it.
 */
async function findStepSample(userId: string, workflowId: string, nodeId: string): Promise<WorkflowStepSample | null> {
  const page = await listWorkflowRuns(userId, workflowId);
  const finished = page.items.filter((run) => !isLiveRunStatus(run.status)).slice(0, SAMPLE_RUNS);
  for (const run of finished) {
    const detail = await getWorkflowRunDetail(userId, run.id);
    const execution = latestExecution(reduceRunEvents(detail.events), nodeId);
    if (execution) return { run: detail.run, execution };
  }
  return null;
}

/**
 * The step's last output from the workflow's runs, as a one-off read (the
 * canvas menu's Pin output on a step whose editor is closed).
 */
export function useFindStepSample(): (workflowId: string, nodeId: string) => Promise<WorkflowStepSample | null> {
  const userId = useWorkflowUserId();
  return useCallback(
    async (workflowId: string, nodeId: string) => (userId ? findStepSample(userId, workflowId, nodeId) : null),
    [userId],
  );
}

/**
 * What the step editor's Test and Output & input steps show (plan 50 R7):
 * the step's run — followed live when the editor's Execute (or the canvas
 * menu's) started one (`runId`), else its newest execution among the
 * workflow's last finished runs. `running` while that run is not over;
 * `runError` when it ended without reaching the step.
 */
export function useStepSample({
  workflowId,
  nodeId,
  runId,
}: {
  workflowId: string | null;
  nodeId: string;
  runId: string | null;
}): {
  sample: WorkflowStepSample | null;
  loading: boolean;
  running: boolean;
  runError: string | null;
} {
  const userId = useWorkflowUserId();
  const followed = useWorkflowRun(runId);
  const [latest, setLatest] = useState<WorkflowStepSample | null>(null);
  const [loading, setLoading] = useState(false);

  // The last output from earlier runs: read once per step (an Execute follows its own run instead).
  useEffect(() => {
    setLatest(null);
    if (!userId || !workflowId || runId) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    findStepSample(userId, workflowId, nodeId)
      .then((found) => {
        if (!cancelled) setLatest(found);
      })
      .catch(() => {
        // No sample shown: "Not run yet".
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [userId, workflowId, nodeId, runId]);

  const run = runId ? followed.run : null;
  const execution = run ? latestExecution(followed.view, nodeId) : null;
  const running = Boolean(runId) && (!run || isLiveRunStatus(run.status));
  const runError =
    run && !running && !execution ? (followed.view.runError?.message ?? run.error ?? i18n.t("workflows:errors.testEndedBefore")) : null;
  return {
    sample: run && execution ? { run, execution } : runId ? null : latest,
    loading: runId ? !run : loading,
    running,
    runError,
  };
}
