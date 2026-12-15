import { i18n } from "@/shared/lib/i18n";
import { useCallback, useEffect, useSyncExternalStore } from "react";

import { listWorkflows } from "@/shared/lib/api";
import type { Workflow } from "@/shared/lib/types";
import { WORKFLOW_LIST_STALE_MS } from "@/features/workflows/lib/builder/consts";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { savedWorkflows } from "@/features/workflows/lib/drafts";

/**
 * The signed-in user's workflows (summaries) for the readers that only need
 * their ids and names (plan 50 R9): the "After a workflow" start's picker in
 * the builder and the run view's "After <source>". One small store shared by
 * every reader on the page — one request at a time, the answer reused for
 * `WORKFLOW_LIST_STALE_MS`, a failure reported with a `retry`; another user
 * starts afresh. `enabled` false asks for nothing. An unsaved Workflow
 * builder draft is left out: it is not one of the user's workflows until saved.
 *
 * Not `useWorkflows`: that one polls while runs are active and reloads on
 * tab focus for the sidebar; these readers need neither.
 */

type ListState = {
  userId: string | null;
  data: Workflow[] | null;
  error: string | null;
  loading: boolean;
  fetchedAt: number;
};

const INITIAL: ListState = { userId: null, data: null, error: null, loading: false, fetchedAt: 0 };

let state: ListState = INITIAL;
let inflight: Promise<void> | null = null;
const listeners = new Set<() => void>();

function update(patch: Partial<ListState>) {
  state = { ...state, ...patch };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const snapshot = () => state;

/** Ask for `userId`'s list unless a fresh one is held (or on its way); `force` asks anyway. */
function load(userId: string, force = false): Promise<void> {
  if (state.userId !== userId) {
    inflight = null;
    update({ ...INITIAL, userId });
  }
  if (inflight) return inflight;
  if (!force && state.data && Date.now() - state.fetchedAt < WORKFLOW_LIST_STALE_MS) return Promise.resolve();
  update({ loading: true, error: null });
  const request = listWorkflows(userId)
    .then((data) => {
      if (state.userId === userId) {
        update({ data: savedWorkflows(data), loading: false, error: null, fetchedAt: Date.now() });
      }
    })
    .catch((err: unknown) => {
      if (state.userId === userId) {
        update({ loading: false, error: err instanceof Error ? err.message : i18n.t("workflows:errors.list") });
      }
    })
    .finally(() => {
      if (inflight === request) inflight = null;
    });
  inflight = request;
  return request;
}

/** Forget the held list (a test, a new session). */
export function resetWorkflowList() {
  inflight = null;
  state = INITIAL;
  for (const listener of listeners) listener();
}

export type WorkflowListState = {
  workflows: Workflow[] | null;
  isLoading: boolean;
  error: string | null;
  retry: () => void;
};

export function useWorkflowList(enabled = true): WorkflowListState {
  const userId = useWorkflowUserId();
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    if (enabled && userId) void load(userId, Boolean(state.error));
  }, [enabled, userId]);
  const retry = useCallback(() => {
    if (userId) void load(userId, true);
  }, [userId]);
  const mine = current.userId === userId;
  return {
    workflows: mine ? current.data : null,
    isLoading: Boolean(enabled && userId) && (!mine || current.loading || (!current.data && !current.error)),
    error: mine ? current.error : null,
    retry,
  };
}
