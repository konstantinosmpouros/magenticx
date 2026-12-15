import { i18n } from "@/shared/lib/i18n";
import { useCallback, useState } from "react";

import { publishWorkflow } from "@/shared/lib/api";
import { ApiError } from "@/shared/lib/http";
import { toWorkflowValidationIssues } from "@/shared/lib/schemas";
import type { Workflow, WorkflowValidationIssue } from "@/shared/lib/types";
import { isStaleDraft } from "@/features/workflows/hooks/useDraftAutosave";

export type WorkflowPublishResult =
  | { ok: true; workflow: Workflow }
  /** 422 `publish_invalid`: the strict check's issues, for the issues pill. */
  | { ok: false; kind: "invalid"; issues: WorkflowValidationIssue[]; message: string }
  /** 409 `stale_draft`: another tab saved a newer draft. */
  | { ok: false; kind: "conflict"; message: string }
  /** The draft could not be saved first, or anything else (a model provider off, the network). */
  | { ok: false; kind: "error"; message: string; error: unknown };

/**
 * Publish (plan 50 R5): save what is still unsent (`flush`), then
 * `POST …/publish` with the draft's revision. The server strict-checks the
 * draft, keeps it as a version when it differs from live and makes it live
 * (the schedule re-synced). Never throws: a refusal comes back as a result.
 */
export function usePublish({
  userId,
  workflowId,
  draftRev,
  flush,
}: {
  userId: string | null;
  /** Read when it publishes: a new workflow gets its id from the save that runs first. */
  workflowId: () => string | null;
  draftRev: () => number;
  flush: () => Promise<boolean>;
}) {
  const [publishing, setPublishing] = useState(false);

  const publish = useCallback(async (): Promise<WorkflowPublishResult> => {
    setPublishing(true);
    try {
      const saved = await flush();
      const id = workflowId();
      if (!saved || !userId || !id)
        return { ok: false, kind: "error", message: i18n.t("workflows:errors.publishDraftUnsaved"), error: null };
      const workflow = await publishWorkflow(userId, id, draftRev());
      return { ok: true, workflow };
    } catch (error) {
      if (isStaleDraft(error))
        return { ok: false, kind: "conflict", message: i18n.t("workflows:errors.changedElsewhere") };
      if (error instanceof ApiError && error.status === 422 && error.detailObject?.code === "publish_invalid") {
        const issues = toWorkflowValidationIssues(error.detailObject.errors);
        return { ok: false, kind: "invalid", issues, message: error.message };
      }
      const message = error instanceof Error && error.message ? error.message : i18n.t("workflows:errors.publish");
      return { ok: false, kind: "error", message, error };
    } finally {
      setPublishing(false);
    }
  }, [userId, workflowId, draftRev, flush]);

  return { publish, publishing };
}
