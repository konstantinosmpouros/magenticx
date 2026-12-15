import { i18n } from "@/shared/lib/i18n";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { listWorkflows } from "@/shared/lib/api";
import type { Workflow, WorkflowSchedule } from "@/shared/lib/types";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { isActiveRunStatus } from "@/features/workflows/lib/runStatus";

/**
 * The least time between two reloads triggered by the tab coming back into
 * view (plan 45): switching tabs back and forth used to reload the list on
 * every return. An explicit `refresh` is never throttled.
 */
export const WORKFLOWS_VISIBLE_RELOAD_MIN_MS = 30_000;

/**
 * How often the list reloads while a workflow's newest run is active
 * (`queued` / `running`), so its row's Running chip turns into the outcome
 * without a reload. Nothing polls otherwise: a `waiting` run only moves when
 * the user answers its approval, in the workflow's own view.
 */
export const WORKFLOWS_RUNNING_POLL_MS = 8_000;

/**
 * Whether a reload says nothing new: the same workflows, in the same order,
 * with the same fields. The list is small (a user's workflows), so a JSON
 * compare is cheap; keeping the previous array is what stops a poll from
 * re-rendering the sidebar and the Automations page.
 */
const sameWorkflows = (a: Workflow[], b: Workflow[]): boolean =>
  a.length === b.length && JSON.stringify(a) === JSON.stringify(b);

/**
 * The signed-in user's workflows (summaries: no spec), for the sidebar's
 * Workflows section and anything else that lists them.
 *
 * Loaded once per user and again when the tab comes back into view (at most
 * once per {@link WORKFLOWS_VISIBLE_RELOAD_MIN_MS}) — a workflow created
 * through the API (or, later, the builder in another tab) shows up without a
 * reload. While any workflow's newest run is active it also reloads every
 * {@link WORKFLOWS_RUNNING_POLL_MS} — never while the tab is hidden, and at
 * once on a return that missed a tick. `refresh` reloads on demand. `isLoading` is the
 * first load only, so a background reload never flashes a skeleton.
 * `setSchedule` swaps one workflow's schedule in place — a pause / resume,
 * shown before (and corrected by) the server's answer.
 */
export function useWorkflows(): {
  workflows: Workflow[];
  isLoading: boolean;
  error: string | null;
  refresh: () => void;
  setSchedule: (workflowId: string, schedule: WorkflowSchedule | null) => void;
} {
  const userId = useWorkflowUserId();
  const [workflows, setWorkflows] = useState<Workflow[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped per load: only the newest response may land (a user switch, a fast refresh).
  const generationRef = useRef(0);
  // When the last load started: both tab-return reloads read it, so a return
  // that both would answer loads once.
  const lastLoadAtRef = useRef(0);

  const load = useCallback(
    async (showLoading: boolean) => {
      const generation = ++generationRef.current;
      if (!userId) {
        setWorkflows([]);
        setError(null);
        setIsLoading(false);
        return;
      }
      lastLoadAtRef.current = Date.now();
      if (showLoading) setIsLoading(true);
      try {
        const next = await listWorkflows(userId);
        if (generation !== generationRef.current) return;
        setWorkflows((prev) => (sameWorkflows(prev, next) ? prev : next));
        setError(null);
      } catch (err) {
        if (generation !== generationRef.current) return;
        setError(err instanceof Error ? err.message : i18n.t("workflows:errors.list"));
      } finally {
        if (generation === generationRef.current) setIsLoading(false);
      }
    },
    [userId],
  );

  useEffect(() => {
    setWorkflows([]);
    void load(true);
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - lastLoadAtRef.current < WORKFLOWS_VISIBLE_RELOAD_MIN_MS) return;
      void load(false);
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      // Drop any response still in flight for this user.
      generationRef.current += 1;
    };
  }, [load]);

  // Poll only while a run is active; the effect restarts when that flips.
  const anyRunning = useMemo(
    () => workflows.some((workflow) => isActiveRunStatus(workflow.lastRun?.status)),
    [workflows],
  );
  useEffect(() => {
    if (!anyRunning) return;
    const tick = () => {
      if (document.visibilityState === "visible") void load(false);
    };
    const timer = window.setInterval(tick, WORKFLOWS_RUNNING_POLL_MS);
    const onVisible = () => {
      if (Date.now() - lastLoadAtRef.current >= WORKFLOWS_RUNNING_POLL_MS) tick();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [anyRunning, load]);

  const refresh = useCallback(() => {
    void load(false);
  }, [load]);

  const setSchedule = useCallback((workflowId: string, schedule: WorkflowSchedule | null) => {
    setWorkflows((current) =>
      current.map((workflow) =>
        workflow.id === workflowId ? { ...workflow, schedule } : workflow,
      ),
    );
  }, []);

  return { workflows, isLoading, error, refresh, setSchedule };
}
