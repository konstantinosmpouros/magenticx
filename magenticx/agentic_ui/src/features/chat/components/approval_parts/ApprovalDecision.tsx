import { useId, type KeyboardEvent } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Check, Loader2, X } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Textarea } from "@/shared/ui/textarea";
import { cn } from "@/shared/lib/utils";

type Decision = "approve" | "reject";

type ApprovalDecisionProps = {
  /** The reason field is open (Reject was pressed). */
  rejecting: boolean;
  reason: string;
  onReasonChange: (value: string) => void;
  /** Reject pressed: open the reason field. */
  onReject: () => void;
  onApprove: () => void;
  /** Back: close the reason field, nothing decided. */
  onBack: () => void;
  /** Send: reject, with the reason as typed. */
  onSend: () => void;
  /** Which decision is being sent (its button spins). */
  busy: Decision | null;
  disabled: boolean;
  /** A batch card's recorded decision, shown on its button (null: undecided).
      Left out for a single action, whose buttons are not toggles. */
  pressed?: Decision | null;
  /** From useRejectPanel: focus lands in the field on open, on Reject on close. */
  fieldRef: (node: HTMLTextAreaElement | null) => void;
  rejectRef: (node: HTMLButtonElement | null) => void;
};

// A strong ease-out (fast start, long settle) for what comes in.
const EASE_OUT: [number, number, number, number] = [0.23, 1, 0.32, 1];

const BUTTON = "h-11 w-full gap-1.5 rounded-full px-4 text-[15px] font-semibold sm:text-sm";
const QUIET =
  "border-border bg-transparent text-foreground hover:border-destructive/40 hover:bg-destructive/10 hover:text-destructive";

/**
 * Ctrl/Cmd+Enter sends the rejection. A plain Enter is left to the field (a
 * newline): in a reason field nothing approves, and nothing is sent by a key a
 * person presses while typing. Escape goes back, as Back does.
 */
const reasonKeyAction = (event: KeyboardEvent<HTMLTextAreaElement>): "send" | "back" | null => {
  if (event.nativeEvent.isComposing) return null;
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) return "send";
  if (event.key === "Escape") return "back";
  return null;
};

/**
 * An approval's decision: Reject and Approve as two equal halves (Approve in
 * the one accent, Reject an outline that turns destructive only under the
 * pointer). Reject swaps the pair, in place, for "Tell the agent why
 * (optional)" with Back and Send. The decision itself is the caller's: this
 * only collects it.
 */
export function ApprovalDecision({
  rejecting,
  reason,
  onReasonChange,
  onReject,
  onApprove,
  onBack,
  onSend,
  busy,
  disabled,
  pressed,
  fieldRef,
  rejectRef,
}: ApprovalDecisionProps) {
  const reduceMotion = useReducedMotion();
  const fieldId = useId();
  // Each side rises in over 220ms (ease-out). The side it replaces goes at
  // once, with no exit: a fading Approve left under the pointer could still
  // take the click meant for the reason field that replaced it.
  const swap = reduceMotion
    ? { initial: { opacity: 0 }, animate: { opacity: 1, transition: { duration: 0.15 } } }
    : {
        initial: { opacity: 0, y: 6 },
        animate: { opacity: 1, y: 0, transition: { duration: 0.22, ease: EASE_OUT } },
      };

  return (
    <div>
      {rejecting ? (
        <motion.div key="reason" {...swap}>
          <div aria-hidden className="mb-3.5 h-px bg-border/70" />
          <label htmlFor={fieldId} className="mb-2 block text-sm font-semibold text-foreground">
            Tell the agent why <span className="font-normal text-muted-foreground">(optional)</span>
          </label>
          <Textarea
            ref={fieldRef}
            id={fieldId}
            rows={3}
            value={reason}
            onChange={(event) => onReasonChange(event.target.value)}
            onKeyDown={(event) => {
              const action = reasonKeyAction(event);
              if (!action) return;
              event.preventDefault();
              if (disabled) return;
              if (action === "send") onSend();
              else onBack();
            }}
            disabled={disabled}
            className="min-h-0 resize-none rounded-[0.875rem] border-border bg-muted/50 px-3 py-3 text-[15px] leading-[1.45] focus-visible:ring-offset-0 sm:text-sm"
          />
          <div className="mt-3 grid grid-cols-2 gap-2.5">
            <Button
              type="button"
              variant="outline"
              onClick={onBack}
              disabled={disabled}
              className={cn(BUTTON, "border-border bg-transparent")}
            >
              Back
            </Button>
            <Button
              type="button"
              aria-label="Send rejection"
              onClick={onSend}
              disabled={disabled}
              className={BUTTON}
            >
              {busy === "reject" ? <Loader2 className="animate-spin" aria-hidden /> : null}
              Send
            </Button>
          </div>
        </motion.div>
      ) : (
        <motion.div key="ask" {...swap} className="grid grid-cols-2 gap-2.5">
          <Button
            ref={rejectRef}
            type="button"
            variant="outline"
            aria-pressed={pressed === undefined ? undefined : pressed === "reject"}
            onClick={onReject}
            disabled={disabled}
            className={cn(
              BUTTON,
              pressed === "reject"
                ? "border-destructive/50 bg-destructive/10 text-destructive hover:bg-destructive/15 hover:text-destructive"
                : QUIET,
            )}
          >
            {pressed === "reject" ? <X aria-hidden /> : null}
            Reject
          </Button>
          <Button
            type="button"
            variant={pressed === "reject" ? "outline" : "default"}
            aria-pressed={pressed === undefined ? undefined : pressed === "approve"}
            onClick={onApprove}
            disabled={disabled}
            className={cn(BUTTON, pressed === "reject" && "border-border bg-transparent")}
          >
            {busy === "approve" ? (
              <Loader2 className="animate-spin" aria-hidden />
            ) : pressed === "approve" ? (
              <Check aria-hidden />
            ) : null}
            Approve
          </Button>
        </motion.div>
      )}
    </div>
  );
}
