/**
 * Whether the chat's draft tile still shows an unsaved draft (plan 50 R10),
 * and the workflow as the server has it now.
 *
 * The tile's event log only says a draft was made; once the user Saves it in
 * the builder it is one of their workflows, and the tile reads "Saved" with
 * no Open draft / Discard footer. So the tile asks the workflow itself: on
 * mount (coming back from the builder remounts the chat) and when the tab
 * gets focus again. A 404 means the draft is gone. Any other failure keeps
 * the last answer (the tile stays as it was), never a guess.
 *
 * The workflow itself (`workflow`) is what the tile's changes view diffs —
 * its draft against its live spec — and its `draftRev` is what Publish and
 * Discard changes send, so they act on exactly the changes shown (a newer
 * edit is a 409, never published or thrown away unseen). `adopt` takes the
 * answer of such an action; `refresh` asks again.
 */
import { useCallback, useEffect, useState } from "react";

import { getWorkflow } from "@/shared/lib/api";
import type { Workflow } from "@/shared/lib/types";
import { isUnsavedAgentDraft } from "@/features/workflows/lib/drafts";

export type WorkflowDraftServerState = "draft" | "saved" | "gone" | null;

export type WorkflowDraftServer = {
  state: WorkflowDraftServerState;
  workflow: Workflow | null;
  adopt: (workflow: Workflow) => void;
  refresh: () => void;
};

export function useWorkflowDraftSaved(
  userId: string | null,
  workflowId: string | undefined,
  enabled: boolean,
): WorkflowDraftServer {
  const [state, setState] = useState<WorkflowDraftServerState>(null);
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    if (!enabled || !userId || !workflowId) return;
    let alive = true;
    const check = () => {
      getWorkflow(userId, workflowId).then(
        (next) => {
          if (!alive) return;
          setWorkflow(next);
          setState(isUnsavedAgentDraft(next) ? "draft" : "saved");
        },
        (error: unknown) => {
          if (alive && (error as { status?: number })?.status === 404) setState("gone");
        },
      );
    };
    check();
    const onVisible = () => {
      if (document.visibilityState === "visible") check();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      alive = false;
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [enabled, userId, workflowId, asked]);
  const adopt = useCallback((next: Workflow) => {
    setWorkflow(next);
    setState(isUnsavedAgentDraft(next) ? "draft" : "saved");
  }, []);
  const refresh = useCallback(() => setAsked((n) => n + 1), []);
  return { state, workflow, adopt, refresh };
}
