import * as React from "react";

import type { Workflow, WorkflowRunTick } from "@/shared/lib/types";
import { listWorkflowRuns } from "@/shared/lib/api";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import {
  RUN_STRIP_CONCURRENCY,
  RUN_STRIP_FETCH_CAP,
  RUN_STRIP_LENGTH,
  RUN_STRIP_RETRY_MS,
  runStripNeedsRead,
  runStripTicks,
} from "@/features/automations/lib/runStrip";

/**
 * Runs read for strips this session, newest first, per `<userId>:<workflowId>`.
 * Module-level so leaving the Automations page and coming back reads nothing
 * again unless a workflow has run since (its `lastRun` is new).
 */
const known = new Map<string, WorkflowRunTick[]>();
/** Reads in flight, and when a read last failed (retried after RUN_STRIP_RETRY_MS). */
const inFlight = new Set<string>();
const failedAt = new Map<string, number>();

const keyOf = (userId: string, workflowId: string) => `${userId}:${workflowId}`;

/** Forget every strip read (tests; a sign-out keys by user anyway). */
export function resetWorkflowRunStrips(): void {
  known.clear();
  inFlight.clear();
  failedAt.clear();
}

/**
 * The Workflows area's run strips (plan 50 R1): each workflow's last runs,
 * oldest first, by workflow id.
 *
 * The list API sends only a workflow's newest run, so the older ones are read
 * from its runs list (`GET …/runs`, first page) — only for workflows that
 * have run, at most `RUN_STRIP_FETCH_CAP` of them in list order, three at a
 * time, and again only when a workflow's newest run is one the earlier read
 * did not have. The newest tick always comes from `lastRun` (kept fresh by
 * the list's poll). A failed read leaves that strip with its newest run and
 * is retried on a later render after a minute.
 */
export function useWorkflowRunStrips(
  workflows: readonly Workflow[],
): Record<string, WorkflowRunTick[]> {
  const userId = useWorkflowUserId();
  // Bumped when a read lands, so the strips re-derive from `known`.
  const [version, setVersion] = React.useState(0);
  // Per mount, not per effect run: a poll's new list re-runs the effect while
  // the reads it started are still landing, and those must still re-render.
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  React.useEffect(() => {
    if (!userId) return;
    const now = Date.now();
    const queue = workflows
      .filter((workflow) => workflow.lastRun)
      .slice(0, RUN_STRIP_FETCH_CAP)
      .map((workflow) => ({ workflow, key: keyOf(userId, workflow.id) }))
      .filter(
        ({ workflow, key }) =>
          runStripNeedsRead(workflow, known.get(key)) &&
          !inFlight.has(key) &&
          now - (failedAt.get(key) ?? 0) >= RUN_STRIP_RETRY_MS,
      );
    if (!queue.length) return;
    for (const { key } of queue) inFlight.add(key);

    const readNext = async (): Promise<void> => {
      const next = queue.shift();
      if (!next) return;
      try {
        // Live runs only, like `lastRun` (test runs never show on the row).
        const page = await listWorkflowRuns(userId, next.workflow.id, null, "live");
        const runs = page.items
          .slice(0, RUN_STRIP_LENGTH)
          .map((run) => ({ id: run.id, status: run.status }));
        // Kept with the newest run in it even if the page lacked it (it landed
        // between the two reads), so it is not read again on every poll.
        const newest = next.workflow.lastRun;
        known.set(
          next.key,
          newest && !runs.some((run) => run.id === newest.id)
            ? [{ id: newest.id, status: newest.status }, ...runs]
            : runs,
        );
        failedAt.delete(next.key);
      } catch {
        // The strip keeps its newest run; a later render retries after a while.
        failedAt.set(next.key, Date.now());
      } finally {
        inFlight.delete(next.key);
      }
      if (mounted.current) setVersion((value) => value + 1);
      await readNext();
    };
    for (let lane = 0; lane < RUN_STRIP_CONCURRENCY; lane++) void readNext();
  }, [userId, workflows]);

  return React.useMemo(() => {
    const strips: Record<string, WorkflowRunTick[]> = {};
    for (const workflow of workflows) {
      strips[workflow.id] = runStripTicks(
        workflow.lastRun,
        userId ? known.get(keyOf(userId, workflow.id)) : undefined,
      );
    }
    return strips;
    // `version` re-derives after a read lands in the module-level map.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workflows, userId, version]);
}
