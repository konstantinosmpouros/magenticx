import { useCallback, useEffect, useRef, useState } from "react";

import { createWorkflow, getWorkflow, saveWorkflowDraft } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import type { Workflow, WorkflowOrigin, WorkflowSpec, WorkflowValidationIssue } from "@/shared/lib/types";
import { normalizeSpec } from "@/features/workflows/lib/builder/draft";
import { DRAFT_AUTOSAVE_MS, saveStatusOf } from "@/features/workflows/lib/builder/draftState";

/** A 409 from `PUT …/draft` or `POST …/publish`: another tab or window saved a newer draft. */
export const isStaleDraft = (error: unknown): boolean =>
  error instanceof ApiError && error.status === 409 && error.detailObject?.code === "stale_draft";

/**
 * The builder's draft autosave on the server (plan 50 R5): the draft is
 * saved `DRAFT_AUTOSAVE_MS` after the last edit, and at once on `flush()`
 * (Ctrl S, a click on the save status, the window losing focus, Back, Publish)
 * and when the builder unmounts with edits still unsent. Every save is a
 * compare-and-set on `draftRev`; a 409 `stale_draft` (another tab saved)
 * stops the autosave and sets `conflict` — the builder offers to reload.
 *
 * A new workflow (`workflowId` null) is created by its first save
 * (`POST …` with `origin`), so opening Blank or a template and leaving it
 * untouched leaves nothing behind; `onCreated` hands the new workflow over.
 *
 * `dirty` and `markSaved` are the draft's (`useWorkflowDraft`): a save marks
 * the spec it SENT as saved, so edits made while it was on its way are still
 * unsaved and go out with the next one. `onSaved` gets each save's strict
 * issues with the spec they are about.
 */
export function useDraftAutosave({
  userId,
  workflowId,
  draftRev,
  origin,
  spec,
  dirty,
  markSaved,
  onCreated,
  onSaved,
}: {
  userId: string | null;
  workflowId: string | null;
  draftRev: number;
  origin: Exclude<WorkflowOrigin, "agent">;
  spec: WorkflowSpec;
  dirty: boolean;
  markSaved: (spec: WorkflowSpec) => void;
  onCreated: (workflow: Workflow) => void;
  onSaved?: (issues: WorkflowValidationIssue[], saved: WorkflowSpec) => void;
}) {
  const [id, setId] = useState<string | null>(workflowId);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [stopped, setStopped] = useState(false);

  // What the save reads when it fires: always the newest.
  const latest = useRef({ spec, dirty, userId, origin, onCreated, onSaved, markSaved });
  latest.current = { spec, dirty, userId, origin, onCreated, onSaved, markSaved };
  const idRef = useRef(workflowId);
  const rev = useRef(draftRev);
  const inFlight = useRef<Promise<boolean> | null>(null);
  const blocked = useRef(false);
  blocked.current = conflict || stopped;

  const send = useCallback(async (): Promise<boolean> => {
    const { spec: current, dirty: changed, userId: user, origin: from } = latest.current;
    // Nothing new — except a workflow not created yet, which an explicit save (Publish, Ctrl S) creates.
    if (!changed && idRef.current) return true;
    if (!user || blocked.current) return false;
    const sent = normalizeSpec(current);
    setSaving(true);
    try {
      if (!idRef.current) {
        const created = await createWorkflow(user, sent, from);
        idRef.current = created.id;
        rev.current = created.draftRev;
        setId(created.id);
        latest.current.markSaved(current);
        latest.current.onCreated(created);
      } else {
        const saved = await saveWorkflowDraft(user, idRef.current, sent, rev.current);
        rev.current = saved.draftRev;
        latest.current.markSaved(current);
        latest.current.onSaved?.(saved.issues, sent);
      }
      setFailed(false);
      return true;
    } catch (error) {
      if (isStaleDraft(error)) setConflict(true);
      else setFailed(true);
      return false;
    } finally {
      setSaving(false);
    }
  }, []);

  /** Save now (resolves true when nothing is left unsaved). One save at a time; a second waits for the first. */
  const flush = useCallback(async (): Promise<boolean> => {
    while (inFlight.current) await inFlight.current;
    const running = send();
    inFlight.current = running;
    try {
      return await running;
    } finally {
      inFlight.current = null;
    }
  }, [send]);

  // The debounce: re-armed by every edit; a failed save waits for the next edit (or a click).
  useEffect(() => {
    if (!dirty || conflict || stopped || !userId) return;
    const timer = window.setTimeout(() => void flush(), DRAFT_AUTOSAVE_MS);
    return () => window.clearTimeout(timer);
  }, [spec, dirty, conflict, stopped, userId, flush]);

  // The window losing focus (another tab, another app) saves at once.
  useEffect(() => {
    const onHide = () => {
      if (document.visibilityState === "hidden" && latest.current.dirty) void flush();
    };
    const onBlur = () => {
      if (latest.current.dirty) void flush();
    };
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("blur", onBlur);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("blur", onBlur);
    };
  }, [flush]);

  // Leaving with edits still unsent: the last save goes out anyway (the request outlives the page).
  useEffect(
    () => () => {
      if (latest.current.dirty && !blocked.current && idRef.current) void send();
    },
    [send],
  );

  /** Take a newer draft from the server (after a reload or a restore): its revision, and the conflict is over. */
  const adopt = useCallback((workflow: Pick<Workflow, "id" | "draftRev">) => {
    idRef.current = workflow.id;
    rev.current = workflow.draftRev;
    setId(workflow.id);
    setConflict(false);
    setFailed(false);
  }, []);

  /** After a conflict: read the workflow again (its newest draft and revision); null when it can't be read. */
  const reload = useCallback(async (): Promise<Workflow | null> => {
    const user = latest.current.userId;
    if (!user || !idRef.current) return null;
    try {
      const workflow = await getWorkflow(user, idRef.current);
      adopt(workflow);
      return workflow;
    } catch {
      return null;
    }
  }, [adopt]);

  /** Stop saving for good (the workflow was deleted). */
  const stop = useCallback(() => {
    blocked.current = true;
    setStopped(true);
  }, []);

  const status = saveStatusOf({ dirty, saving, failed, conflict, exists: id !== null });
  return {
    /** The workflow's id once it exists on the server. */
    workflowId: id,
    status,
    saving,
    conflict,
    /** The id as it is now (a save may just have created it). */
    currentId: () => idRef.current,
    /** The revision the next save / publish must send. */
    draftRev: () => rev.current,
    flush,
    adopt,
    reload,
    stop,
  };
}

export type DraftAutosave = ReturnType<typeof useDraftAutosave>;
