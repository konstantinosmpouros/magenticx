import { useTranslation } from "react-i18next";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { Check, ChevronDown, X } from "lucide-react";

import {
  approvalSentence,
  hasApprovalPanel,
  type ApprovalAction,
} from "@/features/chat/lib/approvalActions";
import { cn } from "@/shared/lib/utils";
import { APPROVAL_EASE } from "@/features/chat/lib/approvalMotion";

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
  const { t } = useTranslation("chat");
  const reduceMotion = useReducedMotion();
  const openable = hasApprovalPanel(action);
  const label = approvalSentence(action);
  // A panel opens and closes as an accordion: its height grows from 0 (and
  // back) while it fades, so the rows below and the card's edge follow in one
  // motion. This animates height, which CLAUDE.md's motion rules otherwise
  // forbid: the user asked twice for a smooth open/close, and the transform-
  // only layout animation (tried, measured) still jumped when a closing panel
  // was removed. It is one small panel for 0.3 s; reduced motion swaps at once.
  const fold = reduceMotion
    ? {
        initial: false as const,
        animate: { opacity: 1 },
        exit: { opacity: 0, transition: { duration: 0 } },
      }
    : {
        initial: { height: 0, opacity: 0 },
        animate: { height: "auto", opacity: 1 },
        exit: { height: 0, opacity: 0 },
        transition: {
          height: { duration: 0.32, ease: APPROVAL_EASE },
          opacity: { duration: 0.24, ease: APPROVAL_EASE },
        },
      };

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
          decision === "approve"
            ? "bg-success"
            : decision === "reject"
              ? "bg-destructive"
              : "bg-transparent",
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
              className={cn(
                "h-4 w-4 shrink-0 text-muted-foreground transition-transform",
                expanded && "rotate-180",
              )}
            />
          ) : null}
        </button>
        <div
          role="group"
          aria-label={t("approval.decisionFor", { label })}
          className="flex shrink-0 items-center rounded-full bg-muted p-0.5"
        >
          <button
            type="button"
            aria-pressed={decision === "reject"}
            aria-label={t("approval.deny")}
            title={t("approval.deny")}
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
            aria-label={t("approval.allow")}
            title={t("approval.allow")}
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
          <motion.div key="reason" {...fold} className="overflow-hidden">
            <div className="px-4 pb-3">
              <ApprovalReasonField
                value={reason}
                onChange={onReasonChange}
                onCancel={onReasonCancel}
                onSend={onReasonDone}
                sendLabel={t("approval.done")}
              />
            </div>
          </motion.div>
        ) : expanded && openable ? (
          <motion.div key="detail" {...fold} className="overflow-hidden">
            <ApprovalDetailPanel action={action} />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}
