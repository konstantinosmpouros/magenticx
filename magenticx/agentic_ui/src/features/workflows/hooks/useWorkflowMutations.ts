import { useCallback } from "react";

import { deleteWorkflow, setWorkflowNotify } from "@/shared/lib/api";
import type { WorkflowNotify } from "@/shared/lib/types";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";

/**
 * The builder's delete and "Notify me", as the signed-in user. Saving is the draft autosave's
 * (`useDraftAutosave`) and publishing `usePublish`'s (plan 50 R5).
 */
export function useWorkflowMutations() {
  const userId = useWorkflowUserId();

  const remove = useCallback(
    async (workflowId: string): Promise<void> => {
      if (!userId) throw new Error("You're signed out.");
      await deleteWorkflow(userId, workflowId);
    },
    [userId],
  );

  const saveNotify = useCallback(
    async (workflowId: string, notify: WorkflowNotify): Promise<WorkflowNotify> => {
      if (!userId) throw new Error("You're signed out.");
      return setWorkflowNotify(userId, workflowId, notify);
    },
    [userId],
  );

  return { remove, saveNotify };
}
