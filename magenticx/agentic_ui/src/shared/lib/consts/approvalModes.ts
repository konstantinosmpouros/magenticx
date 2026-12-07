import type { ApprovalMode } from "../types/conversations";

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
export const APPROVAL_MODE_LABELS: Record<ApprovalMode, string> = {
  always_ask: "Always ask",
  ask_changes: "Ask before changes",
  ask_selected: "Ask for selected tools",
  autopilot: "Autopilot",
};

/** The mode in a word: the composer's run-settings button and its approval tabs. */
export const APPROVAL_MODE_SHORT_LABELS: Record<ApprovalMode, string> = {
  always_ask: "All",
  ask_changes: "Edits",
  ask_selected: "Selected",
  autopilot: "Auto",
};

/**
 * The one-line hint of each mode: the run-settings panel's header for the chosen
 * one. Mirrors the agents service's `approval_policy` table exactly; a server's
 * Trusted flag plays no part in any mode.
 */
export const APPROVAL_MODE_HINTS: Record<ApprovalMode, string> = {
  always_ask: "Every tool call asks you first",
  ask_changes: "Built-in edits, code and every MCP tool ask; reading runs",
  ask_selected: "Only the tools you picked and code execution ask",
  autopilot: "Nothing asks, not even code execution",
};
