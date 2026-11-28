import { APPROVAL_MODES } from "@/shared/lib/consts";
import type { ApprovalMode } from "@/shared/lib/types";

/** The mode after `mode` in the order Shift+Tab cycles, wrapping round. */
export function nextApprovalMode(mode: ApprovalMode): ApprovalMode {
  const index = APPROVAL_MODES.indexOf(mode);
  return APPROVAL_MODES[(index + 1) % APPROVAL_MODES.length];
}
