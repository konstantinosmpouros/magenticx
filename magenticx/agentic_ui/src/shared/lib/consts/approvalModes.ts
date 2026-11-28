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

/** The composer's chip: the mode, compact, next to the effort picker. */
export const APPROVAL_MODE_CHIP_LABELS: Record<ApprovalMode, string> = {
  always_ask: "Ask all",
  ask_changes: "Ask edits",
  ask_selected: "Ask selected",
  autopilot: "Auto",
};

/** The chip on a phone, where the toolbar is tight; the icon carries the rest. */
export const APPROVAL_MODE_SHORT_LABELS: Record<ApprovalMode, string> = {
  always_ask: "All",
  ask_changes: "Edits",
  ask_selected: "Selected",
  autopilot: "Auto",
};

/** The one-line hint under each mode in the chip's menu. */
export const APPROVAL_MODE_HINTS: Record<ApprovalMode, string> = {
  always_ask: "Every tool call waits for you",
  ask_changes: "Reading runs; anything that changes something asks",
  ask_selected: "Only code execution and the tools you picked ask",
  autopilot: "Nothing asks",
};
