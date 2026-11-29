import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion, type Variants } from "framer-motion";
import { Check, CheckCheck, Loader2, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import type { HitlInterrupt } from "@/features/chat/components/message_parts/HitlInterruptCard";
import { ApprovalDecision } from "@/features/chat/components/approval_parts/ApprovalDecision";
import {
  ApprovalEyebrow,
  ApprovalTitle,
} from "@/features/chat/components/approval_parts/ApprovalHeader";
import { ApprovalPreview } from "@/features/chat/components/approval_parts/ApprovalPreview";
import { ApprovalResult } from "@/features/chat/components/approval_parts/ApprovalResult";
import { useApprovalSummaries } from "@/features/chat/hooks/useApprovalSummaries";
import { useRejectPanel } from "@/features/chat/hooks/useRejectPanel";
import { approvalQuestion } from "@/features/chat/lib/approvalPresentation";
import { cn } from "@/shared/lib/utils";

export type HitlActionDecision = { decision: "approve" | "reject"; reason?: string };

type HitlInputTakeoverProps = {
  interrupt: HitlInterrupt;
  pendingCount: number;
  // One decision per action_request, in order. A single-action interrupt sends
  // a one-element list; a batched interrupt sends one entry per gated tool call.
  onResolve: (decisions: HitlActionDecision[]) => Promise<void>;
  /** The chat's approval-mode chip (plan 39): the composer it replaces had it. */
  modeControl?: ReactNode;
  /** The chat is on Autopilot: these calls were asked before the switch. */
  autopilot?: boolean;
};

/** What the card collapses to once a decision went through. */
type Outcome = { kind: "approved" | "rejected"; title: string; detail?: string };

/** The last decision sent, kept so a failed send can be tried again as it was. */
type Sent = {
  resolved: HitlActionDecision[];
  busyKind: "approve" | "reject" | "submit";
  outcome: Outcome;
};

const rejectionDetail = (reason: string) => (reason ? `“${reason}”` : "No reason given");

/** Focus the card itself when focus fell to the page (the composer it replaced went away). */
const focusIfLost = (node: HTMLElement | null) => {
  if (!node) return;
  const active = document.activeElement;
  if (!active || active === document.body) node.focus({ preventScroll: true });
};

// The approval surface that takes over the composer slot while a HITL
// interrupt is pending: a flat card that asks the action as a question, keeps
// its target and content in view, and offers Reject and Approve as equals.
// Reject opens a reason field in place (Back / Send) — no key in it approves.
//
// A batched interrupt (the agent gated several tool calls in one turn) is a
// STACKED DECK: the user decides one card at a time, each slides away to reveal
// the next, and only after the last card are all decisions sent together
// (LangChain resolves the batch atomically) — so some can be approved and
// others rejected. "Approve all" is offered only once the chat is on Autopilot
// (plan 39), as an explicit click.
export function HitlInputTakeover({
  interrupt,
  pendingCount,
  onResolve,
  modeControl = null,
  autopilot = false,
}: HitlInputTakeoverProps) {
  const reduceMotion = useReducedMotion();
  const [busy, setBusy] = useState<"approve" | "reject" | "submit" | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const lastSent = useRef<Sent | null>(null);
  // The interrupt on screen now: a send that returns after the next interrupt
  // arrived must not collapse the new one.
  const currentId = useRef(interrupt.interruptId);
  const panel = useRejectPanel();
  const closePanel = panel.closePanel;
  // One summary per gated tool call: a title and only the fields worth reading
  // (approvalPresentation.ts) — never the middleware's repr of the arguments.
  const actions = useApprovalSummaries(interrupt.content);
  const isBatch = actions.length > 1;
  const total = actions.length;

  // Deck state (batch path): the top card, a per-card decision + reason that can
  // be revisited and overwritten, and the exit gesture for the slide animation.
  const [index, setIndex] = useState(0);
  const [decisions, setDecisions] = useState<("approve" | "reject" | null)[]>(() =>
    actions.map(() => null),
  );
  const [reasons, setReasons] = useState<string[]>(() => actions.map(() => ""));
  const [exitKind, setExitKind] = useState<"approve" | "reject" | "next" | "prev">("next");

  useEffect(() => {
    // New interrupt → fresh deck + form state.
    currentId.current = interrupt.interruptId;
    setReason("");
    setError(null);
    setOutcome(null);
    setBusy(null);
    setIndex(0);
    setDecisions(actions.map(() => null));
    setReasons(actions.map(() => ""));
    closePanel(false);
    lastSent.current = null;
    // Keyboard users start at the card, not on Approve: nothing is pressed by
    // a key that was meant for the composer this card replaced.
    focusIfLost(sectionRef.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [interrupt.interruptId]);

  useEffect(() => {
    if (outcome) focusIfLost(sectionRef.current);
  }, [outcome]);

  const send = async (sent: Sent) => {
    const forId = interrupt.interruptId;
    lastSent.current = sent;
    setBusy(sent.busyKind);
    setError(null);
    try {
      await onResolve(sent.resolved);
      if (currentId.current === forId) setOutcome(sent.outcome);
    } catch (err: unknown) {
      if (currentId.current !== forId) return;
      setError(err instanceof Error ? err.message : "Failed to send decision.");
      setBusy(null);
    }
  };

  const retry = () => {
    if (lastSent.current && busy === null) void send(lastSent.current);
  };

  // ---- single action: one decision, sent at once ----
  const single = actions[0];
  const approveSingle = () =>
    void send({
      resolved: [{ decision: "approve", reason: undefined }],
      busyKind: "approve",
      outcome: { kind: "approved", title: "Approved", detail: single?.title },
    });
  const rejectSingle = () => {
    const trimmed = reason.trim();
    void send({
      resolved: [{ decision: "reject", reason: trimmed || undefined }],
      busyKind: "reject",
      outcome: { kind: "rejected", title: "Rejected", detail: rejectionDetail(trimmed) },
    });
  };

  // ---- batch: decide card by card, then send them together ----
  // Set the current card's decision (overwrite allowed on revisit). The first
  // time a card is decided we auto-advance (the satisfying slide); when
  // re-deciding an already-decided card we stay put so the change is visible.
  const decideCard = (decision: "approve" | "reject") => {
    if (busy) return;
    const wasDecided = decisions[index] !== null;
    setDecisions((prev) => prev.map((d, i) => (i === index ? decision : d)));
    if (!wasDecided && index < total - 1) {
      setExitKind(decision);
      setIndex((i) => i + 1);
    }
  };

  const goTo = (target: number, kind: "next" | "prev") => {
    if (busy || target < 0 || target >= total || target === index) return;
    // Moving away abandons a rejection being written; its text stays with its card.
    closePanel(false);
    setExitKind(kind);
    setIndex(target);
  };

  const setCardReason = (value: string) =>
    setReasons((prev) => prev.map((r, i) => (i === index ? value : r)));

  const decidedCount = decisions.filter((d) => d !== null).length;
  const rejectedCount = decisions.filter((d) => d === "reject").length;
  const approvedCount = total - rejectedCount;
  const allDecided = decidedCount === total;
  const tally = `${approvedCount} approved${rejectedCount ? ` · ${rejectedCount} rejected` : ""}`;

  // Switched to Autopilot while these waited: nothing is approved silently, but
  // one explicit click approves them all instead of a card at a time.
  const approveAll = () =>
    void send({
      resolved: actions.map(() => ({ decision: "approve" as const })),
      busyKind: "submit",
      outcome: { kind: "approved", title: "Approved", detail: `All ${total} actions` },
    });

  const submitAll = () => {
    if (!allDecided) return;
    void send({
      resolved: decisions.map((d, i) => ({
        decision: (d ?? "approve") as "approve" | "reject",
        reason: d === "reject" ? reasons[i].trim() || undefined : undefined,
      })),
      busyKind: "submit",
      outcome: {
        kind: rejectedCount === total ? "rejected" : "approved",
        title: "Decisions sent",
        detail: tally,
      },
    });
  };

  // Moving between actions slides the body sideways; deciding one slides it
  // towards its decision. Reduced motion: a plain fade.
  const slideX: Record<"approve" | "reject" | "next" | "prev", number> = {
    approve: 40,
    reject: -40,
    next: -32,
    prev: 32,
  };
  const bodyVariants: Variants = {
    enter: (kind: keyof typeof slideX) =>
      reduceMotion ? { opacity: 0 } : { opacity: 0, x: -slideX[kind] },
    center: { opacity: 1, x: 0 },
    exit: (kind: keyof typeof slideX) =>
      reduceMotion
        ? { opacity: 0, transition: { duration: 0.1 } }
        : { opacity: 0, x: slideX[kind], transition: { duration: 0.16, ease: "easeIn" } },
  };
  const current = isBatch ? actions[index] : single;
  const disabled = busy !== null;
  const rejecting = panel.open;
  const titleId = `hitl-${interrupt.interruptId}-title`;

  // One pill per action: where you are, and what you decided. On touch each
  // pill keeps its size and takes taps through an invisible 44px-tall area.
  const steps = (
    <div role="tablist" aria-label="Actions" className="flex shrink-0 items-center gap-1.5">
      {actions.map((action, i) => {
        const decided = decisions[i];
        const state =
          decided === "approve" ? " (approved)" : decided === "reject" ? " (rejected)" : "";
        return (
          <button
            key={`step-${i}`}
            type="button"
            role="tab"
            aria-selected={i === index}
            aria-label={`Action ${i + 1}: ${action.title}${state}`}
            onClick={() => goTo(i, i > index ? "next" : "prev")}
            disabled={disabled}
            className={cn(
              "relative touch-hit flex h-8 min-w-8 items-center justify-center rounded-full px-1.5 text-xs font-semibold tabular-nums transition-colors focus-ring [--touch-hit-w:38px]",
              decided === "approve"
                ? "bg-primary/10 text-primary"
                : decided === "reject"
                  ? "bg-destructive/10 text-destructive"
                  : "bg-muted text-muted-foreground hover:text-foreground",
              i === index && "ring-2 ring-primary/40 ring-offset-1 ring-offset-card",
            )}
          >
            {decided === "approve" ? (
              <Check className="h-3.5 w-3.5" aria-hidden />
            ) : decided === "reject" ? (
              <X className="h-3.5 w-3.5" aria-hidden />
            ) : (
              i + 1
            )}
          </button>
        );
      })}
    </div>
  );

  const queue =
    !isBatch && pendingCount > 1 ? (
      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
        1 of {pendingCount}
      </span>
    ) : null;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      aria-labelledby={outcome ? undefined : titleId}
      aria-label={outcome ? "Approval" : undefined}
      data-busy={busy !== null}
      className={cn(
        "z-20 overflow-hidden rounded-[1.4rem] border bg-card outline-none transition-colors duration-200",
        outcome?.kind === "approved" ? "border-success/40" : "border-border",
      )}
    >
      {outcome ? (
        <div className="px-4 py-3.5 sm:px-5">
          <ApprovalResult outcome={outcome.kind} title={outcome.title} detail={outcome.detail} />
        </div>
      ) : (
        <>
          <div className="px-4 pt-4 sm:px-5">
            {isBatch ? (
              <>
                <ApprovalEyebrow label={`${total} actions to review`} aside={steps} />
                <div className="relative">
                  <AnimatePresence mode="popLayout" custom={exitKind} initial={false}>
                    <motion.div
                      key={index}
                      custom={exitKind}
                      variants={bodyVariants}
                      initial="enter"
                      animate="center"
                      exit="exit"
                      transition={
                        reduceMotion
                          ? { duration: 0.12 }
                          : { duration: 0.22, ease: [0.22, 1, 0.36, 1] }
                      }
                    >
                      <ApprovalTitle question={approvalQuestion(current)} id={titleId} />
                      {current ? <ApprovalPreview summary={current} /> : null}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </>
            ) : (
              <div key={interrupt.interruptId}>
                <ApprovalEyebrow aside={queue} />
                <ApprovalTitle question={approvalQuestion(current)} id={titleId} />
                {current ? <ApprovalPreview summary={current} /> : null}
              </div>
            )}
          </div>

          {error ? (
            <div
              role="alert"
              className="flex items-center gap-2 px-4 pt-3 text-xs text-destructive sm:px-5"
            >
              <span className="min-w-0 flex-1 break-words">Couldn't send: {error}</span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={retry}
                disabled={disabled}
                className="h-8 shrink-0 rounded-full px-3 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
              >
                Try again
              </Button>
            </div>
          ) : null}

          <div className="px-4 pb-4 pt-3.5 sm:px-5">
            <ApprovalDecision
              rejecting={rejecting}
              reason={isBatch ? (reasons[index] ?? "") : reason}
              onReasonChange={isBatch ? setCardReason : setReason}
              onReject={panel.openPanel}
              onApprove={() => (isBatch ? decideCard("approve") : approveSingle())}
              onBack={() => closePanel(true)}
              onSend={() => {
                if (!isBatch) return rejectSingle();
                decideCard("reject");
                closePanel(true);
              }}
              busy={busy === "approve" || busy === "reject" ? busy : null}
              disabled={disabled}
              pressed={isBatch ? (decisions[index] ?? null) : undefined}
              fieldRef={panel.fieldRef}
              rejectRef={panel.rejectRef}
            />
          </div>

          {/* ---- several actions: send them together once each is decided ---- */}
          {/* No exit animation: a fading Send button must not take a click. */}
          {isBatch && allDecided && !rejecting ? (
            <motion.div
              key="send"
              initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}
              className="flex items-center justify-between gap-3 border-t border-border/60 px-4 py-3 sm:px-5"
            >
              <span className="text-xs text-muted-foreground">{tally}</span>
              <Button
                type="button"
                onClick={submitAll}
                disabled={disabled}
                className="h-11 shrink-0 gap-1.5 rounded-full px-5 font-semibold"
              >
                {busy === "submit" ? <Loader2 className="animate-spin" aria-hidden /> : null}
                Send decisions
              </Button>
            </motion.div>
          ) : null}

          {/* ---- the chat's approval mode, switchable while this waits ---- */}
          {modeControl ? (
            <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/60 px-2.5 py-2 sm:px-3.5">
              {modeControl}
              {autopilot ? (
                <span className="flex min-w-0 flex-1 items-center justify-end gap-2">
                  <span className="hidden truncate text-xs text-muted-foreground sm:inline">
                    Asked before Autopilot was on.
                  </span>
                  {isBatch ? (
                    <Button
                      type="button"
                      variant="outline"
                      onClick={approveAll}
                      // Not while a rejection is being written: no click there approves.
                      disabled={disabled || rejecting}
                      className="h-9 shrink-0 gap-1.5 rounded-full border-border px-3 text-xs"
                    >
                      <CheckCheck aria-hidden />
                      Approve all {total}
                    </Button>
                  ) : null}
                </span>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
