import { useCallback, useState } from "react";

import type { WorkflowRun, WorkflowTestRunError } from "@/shared/lib/types";
import { usePins } from "@/features/workflows/hooks/usePins";
import { useTestRun } from "@/features/workflows/hooks/useTestRun";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";

/** The run view saves nothing first: the bridge snapshots the stored draft. */
const NOTHING_TO_SAVE = async () => true;

/**
 * The run view's step detail, **Test** section (plan 50 R8): on a step of a
 * finished run — Execute this step (a test run of the draft with
 * `startAt = stopAt = step`), Re-run from here (a test run that forks this
 * run before the step and continues on the draft), Pin its output (this
 * execution's output becomes the step's pin; test runs use it, live runs
 * never). A started run opens (`onOpenRun`); a refusal is kept per step
 * (`errorOf`), with its code (`missing_upstream` names the step to run first).
 */
export function useRunStepTest({
  workflowId,
  run,
  onOpenRun,
}: {
  workflowId: string;
  run: WorkflowRun | null;
  onOpenRun: (runId: string) => void;
}) {
  const userId = useWorkflowUserId();
  const runner = useTestRun({ userId, workflowId: () => workflowId, flush: NOTHING_TO_SAVE });
  const pins = usePins(workflowId);
  const [errors, setErrors] = useState<Record<string, WorkflowTestRunError | null>>({});
  const [pinError, setPinError] = useState<Record<string, string | null>>({});

  const launch = useCallback(
    async (nodeId: string, request: Parameters<typeof runner.start>[0]) => {
      setErrors((current) => ({ ...current, [nodeId]: null }));
      const outcome = await runner.start(request);
      if (outcome.ok) onOpenRun(outcome.runId);
      else setErrors((current) => ({ ...current, [nodeId]: outcome.error }));
    },
    [runner, onOpenRun],
  );

  const execute = useCallback(
    (nodeId: string) => launch(nodeId, { inputs: {}, startAt: nodeId, stopAt: nodeId }),
    [launch],
  );

  const rerunFrom = useCallback(
    (nodeId: string) => {
      if (!run) return Promise.resolve();
      return launch(nodeId, { inputs: {}, startAt: nodeId, forkFromRunId: run.id });
    },
    [launch, run],
  );

  const togglePin = useCallback(
    async (nodeId: string, output: unknown) => {
      const message = pins.pins[nodeId]
        ? await pins.unpin(nodeId)
        : await pins.pin(nodeId, output, run?.id ?? null);
      setPinError((current) => ({ ...current, [nodeId]: message }));
    },
    [pins, run],
  );

  return {
    execute,
    rerunFrom,
    togglePin,
    starting: runner.starting,
    isPinned: (nodeId: string) => Boolean(pins.pins[nodeId]),
    pinBusy: (nodeId: string) => pins.busy === nodeId,
    errorOf: (nodeId: string) => errors[nodeId] ?? null,
    pinErrorOf: (nodeId: string) => pinError[nodeId] ?? null,
  };
}

export type RunStepTest = ReturnType<typeof useRunStepTest>;
