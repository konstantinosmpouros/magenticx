import type { HitlActionDecision, HitlInterrupt } from "@/shared/lib/types";
import { ApprovalCard } from "@/features/chat/components/ApprovalCard";
import type { McpToolOriginOf } from "@/features/chat/lib/mcpToolDirectory";

type HitlInputTakeoverProps = {
  interrupt: HitlInterrupt;
  /** Interrupts waiting in this chat, this one included: "1 of 3 waiting". */
  pendingCount: number;
  onResolve: (decisions: HitlActionDecision[]) => Promise<void>;
  /** Also stop asking for their tool in this chat; without it the card never offers that. */
  onAllowForChat?: (decisions: HitlActionDecision[]) => Promise<void>;
  /** The chat is on Autopilot: these calls were asked before the switch. */
  autopilot?: boolean;
  originOf?: McpToolOriginOf;
};

/**
 * The approval card in the composer's slot while the chat's own run waits on a
 * HITL interrupt. The card itself is `ApprovalCard`, the same one a sub-agent
 * task shows inline (`TaskApprovals`); here it takes focus as it appears, the
 * composer it replaced having held it. Keyed by the interrupt id, so a new
 * interrupt starts a fresh card.
 */
export function HitlInputTakeover(props: HitlInputTakeoverProps) {
  return <ApprovalCard key={props.interrupt.interruptId} {...props} takeover />;
}
