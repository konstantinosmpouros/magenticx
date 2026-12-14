import { useCallback, useRef, useState } from "react";

import { listWorkflowRuns, startWorkflowTestRun } from "@/shared/lib/api";
import type {
  WorkflowStepExecuteState,
  WorkflowTestRunError,
  WorkflowTestRunOutcome,
  WorkflowTestRunRequest,
} from "@/shared/lib/types";
import {
  NO_FINISHED_RUN,
  UNSAVED_DRAFT,
  latestFinishedRun,
  testRunErrorOf,
} from "@/features/workflows/lib/testRun";

/**
 * Test runs from the builder (plan 50 R7): the pending draft edit is saved
 * first (`flush`; a new workflow is created by it), then `POST …/test-runs`
 * runs the draft as it now is. Never throws: a refusal comes back as
 * `{ok: false, error}` (`testRunErrorOf`: its code, message and the steps it
 * names).
 *
 * `start` takes the request as is (Test run, Execute step); `runFrom` is Run
 * from here: it continues the workflow's newest finished run (live or test)
 * from `nodeId`, on the draft — `no_finished_run` when there is none.
 */
export function useTestRun({
  userId,
  workflowId,
  flush,
}: {
  userId: string | null;
  /** Read when it starts: a new workflow gets its id from the save that runs first. */
  workflowId: () => string | null;
  flush: () => Promise<boolean>;
}) {
  const [starting, setStarting] = useState(false);

  /** Save, then start with the request `build` makes for the workflow (or refuse). */
  const launch = useCallback(
    async (
      build: (userId: string, workflowId: string) => Promise<WorkflowTestRunRequest | WorkflowTestRunError>,
    ): Promise<WorkflowTestRunOutcome> => {
      setStarting(true);
      try {
        const saved = await flush();
        const id = workflowId();
        if (!saved || !userId || !id) return { ok: false, error: UNSAVED_DRAFT };
        const request = await build(userId, id);
        if (!("inputs" in request)) return { ok: false, error: request };
        const runId = await startWorkflowTestRun(userId, id, request);
        return { ok: true, runId };
      } catch (error) {
        return { ok: false, error: testRunErrorOf(error) };
      } finally {
        setStarting(false);
      }
    },
    [userId, workflowId, flush],
  );

  const start = useCallback(
    (request: WorkflowTestRunRequest) => launch(async () => request),
    [launch],
  );

  const runFrom = useCallback(
    (nodeId: string) =>
      launch(async (user, id) => {
        const page = await listWorkflowRuns(user, id);
        const source = latestFinishedRun(page.items);
        if (!source) return NO_FINISHED_RUN;
        return { inputs: {}, startAt: nodeId, forkFromRunId: source.id };
      }),
    [launch],
  );

  return { start, runFrom, starting };
}

export type TestRunner = ReturnType<typeof useTestRun>;

const IDLE: WorkflowStepExecuteState = { runId: null, error: null, starting: false };

/**
 * Execute step (plan 50 §3.4) per step: a test run with `startAt = stopAt =
 * step`, which takes its upstream data from pins and earlier runs. Kept per
 * step for the builder's session, so the step editor (opened from the canvas
 * menu or its own Test step) shows the run it started, or why it didn't
 * start (`missing_upstream` names the step to run first).
 */
export function useStepExecute(runner: Pick<TestRunner, "start">) {
  const [states, setStates] = useState<Record<string, WorkflowStepExecuteState>>({});
  const latest = useRef(runner);
  latest.current = runner;

  const execute = useCallback(async (nodeId: string): Promise<WorkflowTestRunOutcome> => {
    setStates((current) => ({ ...current, [nodeId]: { ...(current[nodeId] ?? IDLE), error: null, starting: true } }));
    const outcome = await latest.current.start({ inputs: {}, startAt: nodeId, stopAt: nodeId });
    setStates((current) => ({
      ...current,
      [nodeId]: outcome.ok
        ? { runId: outcome.runId, error: null, starting: false }
        : { runId: current[nodeId]?.runId ?? null, error: outcome.error, starting: false },
    }));
    return outcome;
  }, []);

  const stateOf = useCallback((nodeId: string): WorkflowStepExecuteState => states[nodeId] ?? IDLE, [states]);

  return { execute, stateOf };
}
