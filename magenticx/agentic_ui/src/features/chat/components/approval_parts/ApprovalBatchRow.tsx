import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, ChevronDown, X } from "lucide-react";

import {
  approvalSentence,
  hasApprovalPanel,
  type ApprovalAction,
} from "@/features/chat/lib/approvalActions";
import { cn } from "@/shared/lib/utils";

import { ApprovalMeta, ApprovalSentence, ApprovalToolTile } from "./ApprovalActionParts";
import { ApprovalDetailPanel } from "./ApprovalDetailPanel";
import { ApprovalReasonField } from "./ApprovalReasonField";

type ApprovalBatchRowProps = {
  action: ApprovalAction;
  decision: "approve" | "reject" | null;
  /** Its panel is open (one row at a time). */
  expanded: boolean;
  onToggle: () => void;
  onApprove: () => void;
  /** ✕ on an undecided or allowed row: deny it and ask why. */
  onReject: () => void;
  /** ✕ on a denied row: undecide it. */
  onClear: () => void;
  /** The reason field is open on this row. */
  rejecting: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  /** Back from the reason field: the denial is dropped. */
  onReasonCancel: () => void;
  onReasonDone: () => void;
  disabled: boolean;
  /** Its place in the batch: marks its ✕ so focus can come back to it. */
  index: number;
};

const EASE = [0.22, 1, 0.36, 1] as const;

/**
 * One action of several the agent asked for in one turn: its row (tile, the
 * ask, facts, ✕ / ✓) and, when opened, its panel underneath. A decided row is
 * tinted and marked by a stripe at its edge; the decisions are sent together
 * from the card's footer.
 */
export function ApprovalBatchRow({
  action,
  decision,
  expanded,
  onToggle,
  onApprove,
  onReject,
  onClear,
  rejecting,
  reason,
  onReasonChange,
  onReasonCancel,
  onReasonDone,
  disabled,
  index,
}: ApprovalBatchRowProps) {
  const reduceMotion = useReducedMotion();
  const openable = hasApprovalPanel(action);
  const label = approvalSentence(action);
  // Panels fade in place; nothing animates height (CLAUDE.md, motion rules).
  const enter = reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 };
  const shown = { opacity: 1, y: 0 };

  return (
    <li
      className={cn(
        "relative transition-colors",
        decision === "approve" && "bg-success/[0.04]",
        decision === "reject" && "bg-destructive/[0.035]",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "absolute inset-y-0 left-0 w-[3px] transition-colors",
          decision === "approve" ? "bg-success" : decision === "reject" ? "bg-destructive" : "bg-transparent",
        )}
      />
      <div className="flex min-w-0 items-center gap-2.5 py-2.5 pl-4 pr-3">
        <button
          type="button"
          onClick={openable ? onToggle : undefined}
          aria-expanded={openable ? expanded : undefined}
          disabled={!openable}
          className="focus-ring flex min-w-0 flex-1 items-center gap-2.5 rounded-lg text-left disabled:cursor-default"
        >
          <ApprovalToolTile action={action} size="sm" />
          <span className="flex min-w-0 flex-1 flex-col">
            <ApprovalSentence
              action={action}
              className={cn(
                "truncate text-[13.5px] font-medium",
                decision === "reject" ? "text-muted-foreground" : "text-foreground",
              )}
            />
            <ApprovalMeta action={action} />
          </span>
          {openable ? (
            <ChevronDown
              aria-hidden
              className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", expanded && "rotate-180")}
            />
          ) : null}
        </button>
        <div
          role="group"
          aria-label={`Decision for ${label}`}
          className="flex shrink-0 items-center rounded-full bg-muted p-0.5"
        >
          <button
            type="button"
            aria-pressed={decision === "reject"}
            aria-label="Deny"
            title="Deny"
            data-deny={index}
            disabled={disabled}
            onClick={decision === "reject" ? onClear : onReject}
            className={cn(
              "focus-ring touch-hit flex h-7 w-7 items-center justify-center rounded-full transition-colors",
              decision === "reject"
                ? "bg-destructive text-destructive-foreground shadow-sm"
                : "text-muted-foreground hover:text-destructive",
            )}
          >
            <X className="h-3.5 w-3.5" strokeWidth={2.4} />
          </button>
          <button
            type="button"
            aria-pressed={decision === "approve"}
            aria-label="Allow"
            title="Allow"
            disabled={disabled}
            onClick={onApprove}
            className={cn(
              "focus-ring touch-hit flex h-7 w-7 items-center justify-center rounded-full transition-colors",
              decision === "approve"
                ? "bg-success text-success-foreground shadow-sm"
                : "text-muted-foreground hover:text-success",
            )}
          >
            <Check className="h-3.5 w-3.5" strokeWidth={2.4} />
          </button>
        </div>
      </div>
      <AnimatePresence initial={false}>
        {rejecting ? (
          <motion.div
            key="reason"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0, transition: { duration: 0.1 } }}
            className="px-4 pb-3"
          >
            <ApprovalReasonField
              value={reason}
              onChange={onReasonChange}
              onCancel={onReasonCancel}
              onSend={onReasonDone}
              sendLabel="Done"
            />
          </motion.div>
        ) : expanded && openable ? (
          <motion.div
            key="detail"
            initial={enter}
            animate={shown}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.22, ease: EASE }}
          >
            <ApprovalDetailPanel action={action} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}
