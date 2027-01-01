import { useTranslation } from "react-i18next";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence } from "framer-motion";
import { Check, Info, Loader2, RotateCcw } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { HitlActionDecision, HitlInterrupt } from "@/shared/lib/types";
import {
  ApprovalAsker,
  ApprovalMeta,
  ApprovalSentence,
  ApprovalToolTile,
} from "@/features/chat/components/approval_parts/ApprovalActionParts";
import { ApprovalBatchRow } from "@/features/chat/components/approval_parts/ApprovalBatchRow";
import { ApprovalDetailPanel } from "@/features/chat/components/approval_parts/ApprovalDetailPanel";
import { ApprovalReasonField } from "@/features/chat/components/approval_parts/ApprovalReasonField";
import { ApprovalReceipt } from "@/features/chat/components/approval_parts/ApprovalReceipt";
import { ApprovalSurface } from "@/features/chat/components/approval_parts/ApprovalSurface";
import {
  approvalSentence,
  hasApprovalPanel,
  presentApprovalActions,
} from "@/features/chat/lib/approvalActions";
import type { McpToolOriginOf } from "@/features/chat/lib/mcpToolDirectory";
import { canAllowForChat } from "@/features/inference/hitl";
import { useRunBlockedReason } from "@/features/chat/lib/runBlockContext";

type ApprovalCardProps = {
  interrupt: HitlInterrupt;
  // One decision per action_request, in order. A single-action interrupt sends
  // a one-element list; a batched interrupt sends one entry per gated tool call.
  onResolve: (decisions: HitlActionDecision[]) => Promise<void>;
  /**
   * Allow every call and let their tool run without asking for the rest of the
   * chat. Without it (the builder's Try it) the card never offers that.
   */
  onAllowForChat?: (decisions: HitlActionDecision[]) => Promise<void>;
  /** Interrupts waiting in this chat, this one included: "1 of 3 waiting". */
  pendingCount?: number;
  /** The chat is on Autopilot: these calls were asked before the switch. */
  autopilot?: boolean;
  /**
   * Names the MCP server behind a tool (`useMcpToolOrigins`), so its tile shows
   * that server. A prop, not a hook here: the card stays free of the query.
   */
  originOf?: McpToolOriginOf | null;
  /** Who asks, when it is a sub-agent task rather than the chat's agent. */
  asker?: { name: string; task?: string };
  /**
   * The decision already went through (a sub-agent task's card mounted again
   * before the task's log resolved it): a neutral receipt in place of the ask.
   */
  sent?: boolean;
  /**
   * In the composer's slot: it takes focus when it appears, since the composer
   * it replaced held it. Inline (in a task) it never takes focus unasked.
   */
  takeover?: boolean;
};

type Receipt = { kind: "approved" | "rejected"; text: string; detail?: string };
type BusyKind = "approve" | "reject" | "send" | "chat";
/** The last decision sent, kept so a failed send can be tried again as it was. */
type Sent = { resolved: HitlActionDecision[]; busy: BusyKind; receipt: Receipt };

/** Focus the card itself when focus fell to the page, or is in the part that is going away (`from`). */
const focusIfLost = (node: HTMLElement | null, from?: HTMLElement | null) => {
  if (!node) return;
  const active = document.activeElement;
  if (!active || active === document.body || from?.contains(active)) node.focus({ preventScroll: true });
};

/**
 * The one approval card, wherever a gated call waits: in the composer's slot
 * for the chat's own run (`HitlInputTakeover`), inline in a sub-agent task for
 * the task's (`TaskApprovals`). Each gated call reads as one sentence (what, on
 * what), a line of facts, and — opened underneath, as the card's own lower part
 * — the one detail worth reading: the file, the diff, the command, the brief.
 *
 * One call: Deny / Allow sit beside the ask (two equal halves on a phone), and
 * one click on either is the whole answer. A reason may be written before, in the
 * field under the ask; it goes with the denial and is never a step of its own.
 *
 * Several calls (the agent gated them in one turn): a list, one row each with
 * its own ✕ / ✓, a row's panel opened on demand. The decisions are sent
 * together from the footer once every row is decided (LangChain resolves the
 * batch atomically), so some can be allowed and others denied. "Deny all"
 * sends at once. "Allow all" is
 * offered only once the chat is on Autopilot (plan 39), as an explicit click.
 *
 * "Allow for this chat" stands between them when the backend offers it: one call,
 * or several of the same tool with none decided yet.
 *
 * Once the answer went through, the ask fades into its one-line receipt
 * (`ApprovalSurface`).
 *
 * The approval mode itself is set only from the composer (its chip), never here.
 * Key it by the interrupt id, so a new interrupt starts a fresh card.
 */
export function ApprovalCard({
  interrupt,
  onResolve,
  onAllowForChat,
  pendingCount = 1,
  autopilot = false,
  originOf,
  asker,
  sent = false,
  takeover = false,
}: ApprovalCardProps) {
  const { t } = useTranslation(["chat", "common"]);
  const askRef = useRef<HTMLElement>(null);
  const receiptRef = useRef<HTMLElement>(null);
  const lastSent = useRef<Sent | null>(null);
  const actions = useMemo(
    () => presentApprovalActions(interrupt.content, originOf ?? undefined),
    [interrupt.content, originOf],
  );
  const batch = actions.length > 1;
  const total = actions.length;
  const offersChat = Boolean(onAllowForChat) && canAllowForChat(interrupt.content);

  const [busy, setBusy] = useState<BusyKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [reasons, setReasons] = useState<string[]>(() => actions.map(() => ""));
  const [decisions, setDecisions] = useState<("approve" | "reject" | null)[]>(() => actions.map(() => null));
  // The row whose panel is open: the first one that has something to read.
  const [open, setOpen] = useState(() => actions.findIndex(hasApprovalPanel));

  // Mounted with its answer already sent, it was never an ask here.
  const [asked] = useState(!sent);

  useEffect(() => {
    // Keyboard users start at the card, not on Allow: nothing is pressed by a
    // key that was meant for the composer this card replaced.
    if (takeover) focusIfLost(askRef.current);
  }, [takeover]);
  useEffect(() => {
    if (receipt) focusIfLost(receiptRef.current, askRef.current);
  }, [receipt]);

  const send = async (next: Sent) => {
    lastSent.current = next;
    setBusy(next.busy);
    setError(null);
    try {
      await (next.busy === "chat" && onAllowForChat ? onAllowForChat : onResolve)(next.resolved);
      setReceipt(next.receipt);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : t("approval.sendDecisionFailed"));
      setBusy(null);
    }
  };
  // Sending again resumes the run, so it waits while the agent's provider is
  // off (the composer's banner, hidden under this card, says so too).
  const runBlockedReason = useRunBlockedReason();
  const retry = () => {
    if (runBlockedReason) return;
    if (lastSent.current && busy === null) void send(lastSent.current);
  };

  const setReason = (index: number, value: string) =>
    setReasons((all) => all.map((reason, i) => (i === index ? value : reason)));
  /** One denial, with its reason when one was written. */
  const denial = (index: number): HitlActionDecision => {
    const reason = reasons[index].trim();
    return reason ? { decision: "reject", reason } : { decision: "reject" };
  };
  const setDecision = (index: number, decision: "approve" | "reject" | null) =>
    setDecisions((all) => all.map((d, i) => (i === index ? decision : d)));

  // ---- one call ----
  const single = actions[0];
  const approveSingle = () =>
    void send({
      resolved: [{ decision: "approve" }],
      busy: "approve",
      receipt: { kind: "approved", text: approvalSentence(single) },
    });
  const rejectSingle = () => {
    const answer = denial(0);
    void send({
      resolved: [answer],
      busy: "reject",
      receipt: {
        kind: "rejected",
        text: approvalSentence(single),
        detail: answer.reason ? t("approval.quoted", { text: answer.reason }) : undefined,
      },
    });
  };

  // ---- several calls ----
  const decided = decisions.filter((d) => d !== null).length;
  const denied = decisions.filter((d) => d === "reject").length;
  const left = total - decided;
  const decideRow = (index: number, decision: "approve" | "reject") => {
    setDecision(index, decision);
    // Deciding a row moves the reader on to the next undecided one.
    const next = decisions.findIndex((d, i) => i > index && d === null);
    if (decisions[index] !== decision && next >= 0 && hasApprovalPanel(actions[next])) setOpen(next);
  };
  const sendAll = () =>
    void send({
      resolved: decisions.map((d, i) => (d === "approve" ? { decision: "approve" as const } : denial(i))),
      busy: "send",
      receipt:
        denied === total
          ? { kind: "rejected", text: t("approval.receiptAll", { count: total }) }
          : {
              kind: "approved",
              text: t("approval.receiptSome", { approved: total - denied, count: total }),
              detail: denied ? t("approval.receiptDenied", { count: denied }) : undefined,
            },
    });
  const denyAll = () =>
    void send({
      resolved: actions.map((_, i) => denial(i)),
      busy: "reject",
      receipt: { kind: "rejected", text: t("approval.receiptAll", { count: total }) },
    });
  const allowAll = () =>
    void send({
      resolved: actions.map(() => ({ decision: "approve" as const })),
      busy: "send",
      receipt: { kind: "approved", text: t("approval.receiptAll", { count: total }) },
    });

  // ---- for the whole chat ----
  const allowForChat = () =>
    void send({
      resolved: actions.map(() => ({ decision: "approve" as const })),
      busy: "chat",
      receipt: {
        kind: "approved",
        text: batch ? t("approval.receiptAll", { count: total }) : approvalSentence(single),
        detail: t("approval.receiptForChat"),
      },
    });

  // What this card shows once decided: its own receipt, else — sent from an
  // earlier mount of it — a neutral one.
  const shown = receipt ?? (sent ? { kind: "sent" as const, text: batch ? t("approval.receiptCount", { count: total }) : approvalSentence(single) } : null);
  const disabled = busy !== null;
  const titleId = `hitl-${interrupt.interruptId}-title`;
  const queued = !batch && pendingCount > 1 ? t("approval.queued", { count: pendingCount }) : undefined;
  const askerLine = asker ? <ApprovalAsker name={asker.name} task={asker.task} /> : null;

  // A row of its own above the other two on a card too narrow for all three.
  const chatButton = offersChat ? (
    <Button
      type="button"
      variant="outline"
      onClick={allowForChat}
      disabled={disabled}
      className="h-9 shrink-0 gap-1.5 rounded-full border-primary/60 bg-primary/10 px-4 text-[13px] font-semibold text-primary hover:bg-primary/15 hover:text-primary [@container(max-width:42rem)]:order-first [@container(max-width:42rem)]:col-span-2 [@container(max-width:42rem)]:w-full"
    >
      {busy === "chat" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
      {t("approval.allowForChat")}
    </Button>
  ) : null;

  // One call's Deny / Allow: beside the ask when the card is wide enough, two
  // equal halves below it when not. The card's own width decides (a container
  // query), not the screen's: it is narrow in the builder's Try it panel and in
  // a task's side panel too. With the chat's button it takes a wider card.
  const beside = offersChat ? "[@container(min-width:42rem)]:flex" : "[@container(min-width:30rem)]:flex";
  const below = offersChat ? "[@container(min-width:42rem)]:hidden" : "[@container(min-width:30rem)]:hidden";
  const singleButtons = (
    <>
      <Button
        type="button"
        variant="ghost"
        onClick={rejectSingle}
        disabled={disabled}
        className={cn(
          "h-9 shrink-0 gap-1.5 rounded-full px-3.5 text-[13px] font-medium text-muted-foreground hover:text-destructive",
          offersChat ? "[@container(max-width:42rem)]:bg-muted/60" : "[@container(max-width:30rem)]:bg-muted/60",
        )}
      >
        {busy === "reject" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
        {t("approval.deny")}
      </Button>
      {chatButton}
      <Button
        type="button"
        onClick={approveSingle}
        disabled={disabled}
        className="h-9 shrink-0 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
      >
        {busy === "approve" ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        ) : (
          <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden />
        )}
        {t("approval.allow")}
      </Button>
    </>
  );

  return (
    <div className="relative">
      <AnimatePresence>
        {shown ? (
          <ApprovalSurface
            key="receipt"
            ref={receiptRef}
            takeover={takeover}
            replaces={asked}
            label={t("approval.aria")}
            className={shown.kind === "approved" ? "border-success/30" : shown.kind === "rejected" ? "border-destructive/25" : "border-border"}
          >
            <ApprovalReceipt {...shown} />
          </ApprovalSurface>
        ) : (
          <ApprovalSurface key="ask" ref={askRef} takeover={takeover} labelledBy={titleId} busy={busy !== null} className="border-border">
            {!batch ? (
              // ---------------- one call ----------------
              <>
                <div className="flex items-center gap-3 px-4 py-3.5">
                  <ApprovalToolTile action={single} />
                  <div className="min-w-0 flex-1">
                    {askerLine}
                    <h3 id={titleId} className="text-[15px] font-semibold leading-snug text-foreground">
                      <ApprovalSentence action={single} />
                    </h3>
                    <div className="mt-0.5">
                      <ApprovalMeta action={single} extra={queued} />
                    </div>
                  </div>
                  <div className={cn("hidden shrink-0 items-center", offersChat ? "gap-2" : "gap-1", beside)}>{singleButtons}</div>
                </div>
                <ApprovalDetailPanel action={single} />
              </>
            ) : (
              // ---------------- several calls ----------------
              <>
                <div className="px-4 pb-2.5 pt-4">
                  {askerLine}
                  <h3 id={titleId} className="text-[15px] font-semibold text-foreground">
                    {t("approval.batchTitle", { count: total })}
                  </h3>
                </div>
                <ol className="divide-y divide-border/60 border-t border-border/60">
                  {actions.map((action, i) => (
                    <ApprovalBatchRow
                      key={i}
                      action={action}
                      decision={decisions[i]}
                      expanded={open === i}
                      onToggle={() => setOpen(open === i ? -1 : i)}
                      onApprove={() => decideRow(i, "approve")}
                      onReject={() => decideRow(i, "reject")}
                      onClear={() => setDecision(i, null)}
                      reason={reasons[i]}
                      onReasonChange={(value) => setReason(i, value)}
                      disabled={disabled}
                    />
                  ))}
                </ol>
              </>
            )}

            {error ? (
              <div
                role="alert"
                className="flex items-center gap-2 border-t border-destructive/20 bg-destructive/[0.04] px-4 py-2 text-xs text-destructive"
              >
                <Info className="h-3.5 w-3.5 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 break-words">{t("approval.sendFailed", { error })}</span>
                <button
                  type="button"
                  onClick={retry}
                  disabled={disabled}
                  aria-disabled={runBlockedReason ? true : undefined}
                  data-unavailable={runBlockedReason ? "true" : undefined}
                  title={runBlockedReason ?? undefined}
                  aria-label={runBlockedReason ? t("approval.retryBlocked", { reason: runBlockedReason }) : undefined}
                  className="focus-ring inline-flex h-7 shrink-0 items-center gap-1 rounded-full px-2 font-medium hover:bg-destructive/10 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-transparent"
                >
                  <RotateCcw className="h-3 w-3" aria-hidden /> {t("common:actions.retry")}
                </button>
              </div>
            ) : null}

            {!batch ? (
              // One call: the footer is the optional reason, and a phone's two buttons under it.
              <div className="space-y-2 border-t border-border/60 p-2.5 [@container(min-width:30rem)]:px-3">
                <ApprovalReasonField value={reasons[0]} onChange={(value) => setReason(0, value)} disabled={disabled} />
                <div className={cn("grid grid-cols-2 gap-2", below)}>{singleButtons}</div>
              </div>
            ) : (
              // Wraps: in a language with long words the buttons of a narrow card go under the count.
              <div className="flex min-h-[52px] flex-wrap items-center justify-end gap-2 border-t border-border/60 px-2.5 py-2 [@container(min-width:30rem)]:px-3">
                {/* Where the batch stands: one dot per action, in its order. */}
                <div className="flex min-w-fit flex-1 items-center gap-2.5 pl-1.5">
                  <span aria-hidden className="flex shrink-0 items-center gap-1">
                    {decisions.map((d, i) => (
                      <span
                        key={i}
                        className={cn(
                          "h-2 w-2 rounded-full transition-colors",
                          d === "approve" ? "bg-success" : d === "reject" ? "bg-destructive" : "bg-muted-foreground/25",
                        )}
                      />
                    ))}
                  </span>
                  <span aria-live="polite" className="truncate text-xs tabular-nums text-muted-foreground">
                    {left ? (
                      <>
                        {/* A narrow card (a phone) has Deny all and Decide N more beside it, so the
                            count is "0/3" there; the dots already show which rows are decided. */}
                        <span className="sr-only">{t("approval.decidedOf", { decided, total })}</span>
                        <span aria-hidden className="[@container(min-width:30rem)]:hidden">{t("approval.decidedShort", { decided, total })}</span>
                        <span aria-hidden className="hidden [@container(min-width:30rem)]:inline">
                          {t("approval.decidedOf", { decided, total })}
                        </span>
                      </>
                    ) : denied ? (
                      t("approval.allowedDenied", { allowed: total - denied, denied })
                    ) : (
                      t("approval.allAllowed")
                    )}
                  </span>
                </div>
                {autopilot && decided === 0 ? chatButton : null}
                {autopilot && decided === 0 ? (
                  <Button
                    type="button"
                    onClick={allowAll}
                    disabled={disabled}
                    className="h-9 shrink-0 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
                  >
                    {busy === "send" ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                    ) : (
                      <Check className="h-3.5 w-3.5" strokeWidth={2.5} aria-hidden />
                    )}
                    {t("approval.allowAll", { count: total })}
                  </Button>
                ) : (
                  <>
                    {decided === 0 ? (
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={denyAll}
                        disabled={disabled}
                        className="h-9 shrink-0 gap-1.5 rounded-full px-3.5 text-[13px] font-medium text-muted-foreground hover:text-destructive"
                      >
                        {busy === "reject" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                        {t("approval.denyAll")}
                      </Button>
                    ) : null}
                    {decided === 0 ? chatButton : null}
                    <Button
                      type="button"
                      disabled={left > 0 || disabled}
                      onClick={sendAll}
                      className="h-9 shrink-0 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
                    >
                      {busy === "send" ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
                      {left > 0 ? t("approval.decideMore", { count: left }) : t("approval.send")}
                    </Button>
                  </>
                )}
              </div>
            )}
          </ApprovalSurface>
        )}
      </AnimatePresence>
    </div>
  );
}
