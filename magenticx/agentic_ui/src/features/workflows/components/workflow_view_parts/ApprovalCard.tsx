import * as React from "react";
import { Check, Loader2, ShieldAlert, Wrench, X } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { WorkflowApprovalDecision, WorkflowPendingApproval } from "@/shared/lib/types";
import { toolTitle } from "@/features/chat/lib/toolPresentation";
import { errorText, hasContent } from "@/features/workflows/lib/format";
import { AGENT_APPROVAL_TYPE } from "@/features/workflows/lib/runReducer";
import { JsonView } from "./JsonView";
import { useTranslation } from "react-i18next";

/*
 * The approval a waiting workflow execution is paused on: its message, the
 * payload it is asking about, an optional comment, Approve / Reject. In the
 * chat's HitlInterruptCard chrome (amber border, shield, one solid
 * affirmative and one quiet deny) — not that component itself, which reads a
 * chat interrupt's tool-call action requests; a workflow approval carries a
 * message and a free payload instead. An agent step's approval (plan 50 R9,
 * `workflow.agent_approval`) lists the tool calls its agent wants to make,
 * each by the chat's tool title with its arguments; one answer covers all.
 */

type ApprovalCardProps = {
  approval: WorkflowPendingApproval;
  onResolve: (decision: WorkflowApprovalDecision, comment?: string) => Promise<void>;
  className?: string;
};

export function ApprovalCard({ approval, onResolve, className }: ApprovalCardProps) {
  const { t } = useTranslation("workflows");
  const [busy, setBusy] = React.useState<WorkflowApprovalDecision | null>(null);
  const [comment, setComment] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const commentId = React.useId();
  // An agent step's tool calls (plan 50 R9): listed one by one, in the chat's tool titles.
  const actions = approval.actions ?? [];
  const agentAsks = approval.type === AGENT_APPROVAL_TYPE && actions.length > 0;
  const allowed = approval.allowedDecisions.length
    ? approval.allowedDecisions
    : (["approve", "reject"] as WorkflowApprovalDecision[]);

  const decide = async (decision: WorkflowApprovalDecision) => {
    setBusy(decision);
    setError(null);
    try {
      await onResolve(decision, comment.trim() || undefined);
    } catch (err) {
      setError(errorText(err, t("approval.sendFailed")));
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-label={t("approval.required")}
      className={cn(
        "relative overflow-hidden rounded-[24px] border border-warning/45 bg-card px-4 py-3.5 shadow-card",
        className,
      )}
    >
      <div className="pointer-events-none absolute inset-x-0 top-0 h-14 bg-gradient-to-b from-warning/[0.10] via-warning/[0.04] to-transparent" />
      <div className="relative mb-2.5 flex items-center gap-2">
        <span className="flex h-7 w-7 items-center justify-center rounded-full bg-warning/[0.18] text-warning">
          <ShieldAlert className="h-3.5 w-3.5" aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <h4 className="truncate text-[13px] font-semibold text-foreground">
            {agentAsks
              ? t("approval.agentAsks", { agent: approval.agent ?? t("agentStep.theAgent") })
              : t("approval.required")}
          </h4>
          <p className="text-xs text-muted-foreground">
            {agentAsks && actions.length > 1
              ? t("approval.pausedAll")
              : t("approval.paused")}
          </p>
        </div>
      </div>

      {approval.message ? (
        <p className="relative mb-3 whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground">
          {approval.message}
        </p>
      ) : null}

      {agentAsks ? (
        <ul className="relative mb-3 space-y-2" aria-label={t("approval.toolCalls")} data-testid="agent-approval-actions">
          {actions.map((action, index) => (
            <li key={`${action.name}-${index}`} className="min-w-0">
              <div className="flex min-w-0 items-center gap-2">
                <span className="flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-full bg-primary/[0.1] text-primary">
                  <Wrench className="h-3 w-3" aria-hidden />
                </span>
                <span className="min-w-0 truncate text-[13px] font-medium text-foreground">
                  {toolTitle(action.name, action.args)}
                </span>
              </div>
              {action.description ? (
                <p className="ml-8 mt-0.5 text-xs leading-5 text-muted-foreground">{action.description}</p>
              ) : null}
              {hasContent(action.args) ? (
                <JsonView value={action.args} title={t("approval.arguments")} className="ml-8 mt-1.5" />
              ) : null}
            </li>
          ))}
        </ul>
      ) : hasContent(approval.payload) ? (
        <JsonView value={approval.payload} title={t("approval.details")} className="relative mb-3" />
      ) : null}

      <label
        htmlFor={commentId}
        className="relative mb-1 block text-xs font-medium text-muted-foreground"
      >
        {t("approval.comment")}
      </label>
      <textarea
        id={commentId}
        value={comment}
        onChange={(event) => setComment(event.target.value)}
        rows={2}
        disabled={busy !== null}
        className="relative mb-3 w-full resize-none rounded-xl border border-border bg-background px-3 py-2 text-[13px] leading-5 text-foreground placeholder:text-muted-foreground/70 focus-ring disabled:opacity-60"
      />

      {error ? (
        <p role="alert" className="relative mb-2 text-xs text-destructive">
          {error}
        </p>
      ) : null}

      <div className="relative flex items-center justify-end gap-2">
        {allowed.includes("reject") ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => void decide("reject")}
            disabled={busy !== null}
            className="min-h-[2.5rem] gap-1.5 border-border text-muted-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive focus-visible:border-destructive/40 focus-visible:text-destructive"
          >
            {busy === "reject" ? (
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
            ) : (
              <X className="h-3.5 w-3.5" aria-hidden />
            )}
            {t("approval.reject")}
          </Button>
        ) : null}
        {allowed.includes("approve") ? (
          <Button
            type="button"
            size="sm"
            onClick={() => void decide("approve")}
            disabled={busy !== null}
            className="min-h-[2.5rem] gap-1.5 bg-success text-success-foreground transition-colors hover:bg-success/90"
          >
            {busy === "approve" ? (
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden />
            ) : (
              <Check className="h-3.5 w-3.5" aria-hidden />
            )}
            {t("approval.approve")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
