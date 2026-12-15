import { i18n } from "@/shared/lib/i18n";
import { useCallback, useContext, useState } from "react";

import { deleteWorkflowHeaderSecret, putWorkflowHeaderSecret } from "@/shared/lib/api";
import { useWorkflowUserId } from "@/features/workflows/hooks/useWorkflowUserId";
import { WorkflowDraftContext } from "@/features/workflows/lib/builder/secretHeaders";

/** The message a failed save or removal shows (the bridge's own; it never carries the value). */
function messageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Save or remove one HTTP request step's secret header value (plan 50 §9).
 * The draft is saved first (`flush`), so the step the value belongs to exists
 * on the server. Both resolve to null when done or to a message (never throw,
 * never carry the value).
 */
export function useHeaderSecret(nodeId: string) {
  const userId = useWorkflowUserId();
  const { workflowId, flush } = useContext(WorkflowDraftContext);
  const [busy, setBusy] = useState(false);

  const save = useCallback(
    async (header: string, value: string): Promise<string | null> => {
      if (!userId || !workflowId) return i18n.t("workflows:errors.notSavedYet");
      setBusy(true);
      try {
        await flush();
        await putWorkflowHeaderSecret(userId, workflowId, { nodeId, header, value });
        return null;
      } catch (error) {
        return messageOf(error, i18n.t("workflows:errors.secretSave"));
      } finally {
        setBusy(false);
      }
    },
    [userId, workflowId, flush, nodeId],
  );

  const remove = useCallback(
    async (header: string): Promise<string | null> => {
      if (!userId || !workflowId) return null;
      setBusy(true);
      try {
        await deleteWorkflowHeaderSecret(userId, workflowId, nodeId, header);
        return null;
      } catch (error) {
        return messageOf(error, i18n.t("workflows:errors.secretRemove"));
      } finally {
        setBusy(false);
      }
    },
    [userId, workflowId, nodeId],
  );

  return { save, remove, busy, ready: Boolean(userId && workflowId) };
}
