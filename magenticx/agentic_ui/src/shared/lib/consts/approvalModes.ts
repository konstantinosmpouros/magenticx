import type { ApprovalMode } from "../types/conversations";
import { i18n } from "../i18n";
import { lazyRecord } from "../i18nRecord";

/** The approval modes (plan 39), most careful first — the order Shift+Tab cycles. */
export const APPROVAL_MODES: readonly ApprovalMode[] = [
  "always_ask",
  "ask_changes",
  "ask_selected",
  "autopilot",
];

/** A conversation that never switched, for someone who never picked one. */
export const DEFAULT_APPROVAL_MODE: ApprovalMode = "ask_changes";

/** What each mode is called: the chip's menu, the Approvals tab, the task form. */
export const APPROVAL_MODE_LABELS: Record<ApprovalMode, string> = lazyRecord(APPROVAL_MODES, (mode) =>
  i18n.t(`common:lib.approvalModes.${mode}.label`),
);

/** The mode in a word: the composer's run-settings button and its approval tabs. */
export const APPROVAL_MODE_SHORT_LABELS: Record<ApprovalMode, string> = lazyRecord(APPROVAL_MODES, (mode) =>
  i18n.t(`common:lib.approvalModes.${mode}.short`),
);

/**
 * The one-line hint of each mode: the run-settings panel's header for the chosen
 * one. Mirrors the agents service's `approval_policy` table exactly; a server's
 * Trusted flag plays no part in any mode.
 */
export const APPROVAL_MODE_HINTS: Record<ApprovalMode, string> = lazyRecord(APPROVAL_MODES, (mode) =>
  i18n.t(`common:lib.approvalModes.${mode}.hint`),
);
