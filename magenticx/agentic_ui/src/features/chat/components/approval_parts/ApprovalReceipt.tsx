import { useTranslation } from "react-i18next";
import { Check, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";

type ApprovalReceiptProps = {
  /**
   * "sent": the decision went through but this card does not know which it was
   * (a sub-agent task's card mounted again after its decision was sent, before
   * the task's log resolved the interrupt). Neutral, never a guessed outcome.
   */
  kind: "approved" | "rejected" | "sent";
  /** What was decided: the ask, or "2 of 3 actions". */
  text: string;
  /** The reason given, quoted, or "1 denied". */
  detail?: string;
};

const LABEL_KEY = {
  approved: "approval.allowed",
  rejected: "approval.denied",
  sent: "approval.decisionSent",
} as const satisfies Record<ApprovalReceiptProps["kind"], string>;

const MARK: Record<ApprovalReceiptProps["kind"], string> = {
  approved: "bg-success/12 text-success",
  rejected: "bg-destructive/10 text-destructive",
  sent: "bg-muted text-muted-foreground",
};

/** What the approval card collapses to once the decision went through: one quiet line. */
export function ApprovalReceipt({ kind, text, detail }: ApprovalReceiptProps) {
  const { t } = useTranslation("chat");
  return (
    <div className="flex min-w-0 items-center gap-2.5 px-4 py-3">
      <span
        aria-hidden
        className={cn("flex h-6 w-6 shrink-0 items-center justify-center rounded-full", MARK[kind])}
      >
        {kind === "rejected" ? (
          <X className="h-3.5 w-3.5" strokeWidth={2.5} />
        ) : (
          <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
        )}
      </span>
      <span role="status" className="min-w-0 truncate text-[13px] text-muted-foreground">
        <span className="font-medium text-foreground">{t(LABEL_KEY[kind])}</span>
        {text ? ` · ${text}` : null}
        {detail ? <span> — {detail}</span> : null}
      </span>
    </div>
  );
}
