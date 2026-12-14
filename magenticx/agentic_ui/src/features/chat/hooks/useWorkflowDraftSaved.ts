/**
 * Whether the chat's draft tile still shows an unsaved draft (plan 50 R10).
 * The tile's event log only says a draft was made; once the user Saves it in
 * the builder it is one of their workflows, and the tile reads "Saved" with
 * no Open draft / Discard footer. So the tile asks the workflow itself: on
 * mount (coming back from the builder remounts the chat) and when the tab
 * gets focus again. A 404 means the draft is gone. Any other failure keeps
 * the last answer (the tile stays as it was), never a guess.
 */
import { useEffect, useState } from "react";

import { getWorkflow } from "@/shared/lib/api";
import { isUnsavedAgentDraft } from "@/features/workflows/lib/drafts";

export type WorkflowDraftServerState = "draft" | "saved" | "gone" | null;

export function useWorkflowDraftSaved(userId: string | null, workflowId: string | undefined, enabled: boolean): WorkflowDraftServerState {
  const [state, setState] = useState<WorkflowDraftServerState>(null);
  useEffect(() => {
    if (!enabled || !userId || !workflowId) return;
    let alive = true;
    const check = () => {
      getWorkflow(userId, workflowId).then(
        (workflow) => {
          if (alive) setState(isUnsavedAgentDraft(workflow) ? "draft" : "saved");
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
  }, [enabled, userId, workflowId]);
  return state;
}
