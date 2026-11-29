import { useId, useState } from "react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import { useApprovalSummaries } from "@/features/chat/hooks/useApprovalSummaries";
import { useRejectPanel } from "@/features/chat/hooks/useRejectPanel";
import { approvalHeadline, approvalQuestion } from "@/features/chat/lib/approvalPresentation";
import { ApprovalDecision } from "@/features/chat/components/approval_parts/ApprovalDecision";
import {
  ApprovalEyebrow,
  ApprovalTitle,
} from "@/features/chat/components/approval_parts/ApprovalHeader";
import { ApprovalPreview } from "@/features/chat/components/approval_parts/ApprovalPreview";
import { ApprovalResult } from "@/features/chat/components/approval_parts/ApprovalResult";
import { HitlSummaryList } from "./HitlActionSummary";

export type HitlInterrupt = {
  // LangGraph interrupt's unique id — distinguishes consecutive HITLs that
  // share the same conversation thread_id. Required so the modal can dedupe
  // and track resolution per-interrupt rather than per-thread.
  interruptId: string;
  threadId: string;
  content: unknown;
};

// --------------------------------------------------------------------------
// HitlInterruptCard — the actionable approve/reject UI for one HITL interrupt
// --------------------------------------------------------------------------

type HitlInterruptCardProps = {
  interrupt: HitlInterrupt;
  resolved: boolean;
  // How the interrupt was resolved, when the event log knows it. Falls back
  // to a neutral "Decision sent" while the bridge holds an accepted decision
  // the log has not resolved yet — a temporary state (decisionsInFlight.ts):
  // pass `resolved` from the log or from `isDecisionInFlight`, never from a
  // marker that outlives a lost decision.
  resolution?: "approved" | "rejected" | null;
  onResolve: (decision: "approve" | "reject", reason?: string) => Promise<void>;
  className?: string;
};

const CARD = "rounded-[1.4rem] border bg-card";

// The smallest reusable approval unit, in the same flat card as the input-bar
// takeover (HitlInputTakeover): the action asked as a question, its target and
// content in view, Reject and Approve as equals, Reject opening a reason field
// in place. One decision covers every action in the interrupt. Once resolved
// it collapses to one line. The pending approval in a chat surfaces as the
// takeover, which drives the same resolver.
export function HitlInterruptCard({
  interrupt,
  resolved,
  resolution,
  onResolve,
  className,
}: HitlInterruptCardProps) {
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  // What this card sent, so its result can quote the reason. Shown only while
  // `resolved` says so: a decision the bridge lost brings the card back.
  const [sent, setSent] = useState<{ decision: "approve" | "reject"; reason: string } | null>(null);
  const panel = useRejectPanel();
  const titleId = useId();
  const summaries = useApprovalSummaries(interrupt.content);
  const headline = approvalHeadline(summaries);
  const single = summaries.length === 1 ? summaries[0] : undefined;

  const handle = async (decision: "approve" | "reject") => {
    // The reason belongs to a rejection: it is typed only after Reject.
    const trimmed = decision === "reject" ? reason.trim() : "";
    setBusy(decision);
    setError(null);
    try {
      await onResolve(decision, trimmed || undefined);
      setSent({ decision, reason: trimmed });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Failed to send decision.";
      setError(message);
    } finally {
      setBusy(null);
    }
  };

  if (resolved) {
    const outcome =
      resolution === "approved" ? "approved" : resolution === "rejected" ? "rejected" : "sent";
    const detail =
      outcome === "rejected" && sent?.decision === "reject"
        ? sent.reason
          ? `“${sent.reason}”`
          : "No reason given"
        : headline;
    return (
      <div
        className={cn(
          CARD,
          "px-4 py-3",
          outcome === "approved" ? "border-success/40" : "border-border",
          className,
        )}
      >
        <ApprovalResult
          outcome={outcome}
          title={
            outcome === "approved"
              ? "Approved"
              : outcome === "rejected"
                ? "Rejected"
                : "Decision sent"
          }
          detail={detail}
        />
      </div>
    );
  }

  return (
    <section aria-labelledby={titleId} className={cn(CARD, "border-border", className)}>
      <div className="px-4 pt-4">
        <ApprovalEyebrow />
        <ApprovalTitle
          id={titleId}
          question={single ? approvalQuestion(single) : `Allow ${summaries.length} actions?`}
        />
        {single ? (
          <ApprovalPreview summary={single} />
        ) : (
          <HitlSummaryList summaries={summaries} className="mt-3" />
        )}
      </div>

      {error ? (
        <div role="alert" className="flex items-center gap-2 px-4 pt-3 text-xs text-destructive">
          <span className="min-w-0 flex-1 break-words">Couldn't send: {error}</span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => void handle(panel.open ? "reject" : "approve")}
            disabled={busy !== null}
            className="h-8 shrink-0 rounded-full px-3 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
          >
            Try again
          </Button>
        </div>
      ) : null}

      <div className="px-4 pb-4 pt-3.5">
        <ApprovalDecision
          rejecting={panel.open}
          reason={reason}
          onReasonChange={setReason}
          onReject={panel.openPanel}
          onApprove={() => void handle("approve")}
          onBack={() => panel.closePanel(true)}
          onSend={() => void handle("reject")}
          busy={busy}
          disabled={busy !== null}
          fieldRef={panel.fieldRef}
          rejectRef={panel.rejectRef}
        />
      </div>
    </section>
  );
}
