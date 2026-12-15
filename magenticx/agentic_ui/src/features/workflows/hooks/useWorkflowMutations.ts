import { i18n } from "@/shared/lib/i18n";
import { useCallback } from "react";

import { deleteWorkflow, discardAgentWorkflow, setWorkflowNotify } from "@/shared/lib/api";
import type { WorkflowNotify } from "@/shared/lib/types";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";

/**
 * The builder's delete and "Notify me", and a draft's discard (the
 * Automations page's "Delete draft"), as the signed-in user. Saving is the draft autosave's
 * (`useDraftAutosave`) and publishing `usePublish`'s (plan 50 R5).
 */
export function useWorkflowMutations() {
  const userId = useWorkflowUserId();

  const remove = useCallback(
    async (workflowId: string): Promise<void> => {
      if (!userId) throw new Error(i18n.t("workflows:errors.signedOut"));
      await deleteWorkflow(userId, workflowId);
    },
    [userId],
  );

  /** Delete an unsaved, never-published draft with its test runs (`POST …/discard`). */
  const discard = useCallback(
    async (workflowId: string): Promise<void> => {
      if (!userId) throw new Error(i18n.t("workflows:errors.signedOut"));
      await discardAgentWorkflow(userId, workflowId);
    },
    [userId],
  );

  const saveNotify = useCallback(
    async (workflowId: string, notify: WorkflowNotify): Promise<WorkflowNotify> => {
      if (!userId) throw new Error(i18n.t("workflows:errors.signedOut"));
      return setWorkflowNotify(userId, workflowId, notify);
    },
    [userId],
  );

  return { remove, discard, saveNotify };
}
