import { Check, X } from "lucide-react";

import { cn } from "@/shared/lib/utils";

type ApprovalReceiptProps = {
  kind: "approved" | "rejected";
  /** What was decided: the ask, or "2 of 3 actions". */
  text: string;
  /** The reason given, quoted, or "1 denied". */
  detail?: string;
};

/** What the approval card collapses to once the decision went through: one quiet line. */
export function ApprovalReceipt({ kind, text, detail }: ApprovalReceiptProps) {
  return (
    <div className="flex min-w-0 items-center gap-2.5 px-4 py-3">
      <span
        aria-hidden
        className={cn(
          "flex h-6 w-6 shrink-0 items-center justify-center rounded-full",
          kind === "approved" ? "bg-success/12 text-success" : "bg-destructive/10 text-destructive",
        )}
      >
        {kind === "approved" ? (
          <Check className="h-3.5 w-3.5" strokeWidth={2.5} />
        ) : (
          <X className="h-3.5 w-3.5" strokeWidth={2.5} />
        )}
      </span>
      <span role="status" className="min-w-0 truncate text-[13px] text-muted-foreground">
        <span className="font-medium text-foreground">{kind === "approved" ? "Allowed" : "Denied"}</span>
        {text ? ` · ${text}` : null}
        {detail ? <span> — {detail}</span> : null}
      </span>
    </div>
  );
}
