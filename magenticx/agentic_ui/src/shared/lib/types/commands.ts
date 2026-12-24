import type { LucideIcon } from "lucide-react";

// ------------------------------------------------------
// Slash commands (plan 35)
// ------------------------------------------------------

// `SlashCommand` is inferred from its Zod contract in `../schemas`.
export type { SlashCommand } from "../schemas";

/** The command a user message runs — only its name: the argument is the
 *  message's content, and the instruction lives in the agents service. */
export type CommandRef = { name: string };

/**
 * An agent-kind command's mode in the composer (plan 50 §3.8, the shared
 * pattern: `/workflow`, `/research`, and `/plan` later). While it is on,
 * a chip right of the composer's "+" names the agent that answers the next
 * message; its ✕ (or Backspace in an empty composer) calls `onExit`, and the
 * next message goes to the agent the composer had before.
 */
export type ComposerAgentMode = {
  /** The command that turned the mode on (`workflow`). */
  command: string;
  /**
   * The agent that answers while the mode is on — null while the mode is
   * only armed (switched on from the "+" menu before the agent has answered:
   * the next send runs the command on the conversation's agent).
   */
  agentId: string | null;
  /** The agent's name on the chip ("Workflow builder"). */
  label: string;
  icon: LucideIcon;
  /** The composer's placeholder while the mode is on (else "Message <label>..."). */
  placeholder?: string;
  onExit: () => void;
};

/**
 * A mode the composer's "+" menu switches on and off (Deep research, the
 * Workflow builder): one state with the chip, so the menu's check and the
 * chip's ✕ always agree. The row is drawn from it, and its availability read
 * from the catalog row of `command`.
 */
export type ComposerModeToggle = {
  /** The agent command the mode runs (`workflow`, `research`): the row's id and its catalog row. */
  command: string;
  icon: LucideIcon;
  /** The row's label and accessible name. */
  label: string;
  ariaLabel: string;
  on: boolean;
  /** Why it cannot be switched on now (a run is going…), or null. */
  unavailableReason: string | null;
  toggle: () => void;
};

/**
 * How a row of the composer's "+" menu behaves: `action` runs and closes the
 * menu, `toggle` flips a state shown with a check, `submenu` opens `items`
 * to its side (Connectors).
 */
export type ComposerMenuItemKind = "action" | "toggle" | "submenu";

/**
 * One row of the composer's "+" menu, as data: the menu renders whatever
 * list it is given, so a new row (Research, files, artifacts…) is one more
 * entry, not new markup.
 */
export type ComposerMenuItem = {
  id: string;
  icon: LucideIcon;
  /** A service's logo in the icon's place (a connector's row). */
  logo?: { host: string | null; name: string };
  label: string;
  /** The row's accessible name (the visible label alone can be too terse). */
  ariaLabel: string;
  kind: ComposerMenuItemKind;
  /** A shortcut or key shown muted on the right ("Ctrl+U", "/"). */
  hint?: string | null;
  /** The shortcut for assistive tech, in `aria-keyshortcuts` form ("Control+U"). */
  keyShortcuts?: string;
  /** A toggle's state. */
  checked?: boolean;
  /** Why the row cannot be used now: it is dimmed and says so under its label. */
  disabledReason?: string | null;
  /**
   * What fixes it, when the app can take the user there (Deep research without
   * a web search server → Plugins): the dimmed row stays clickable and runs
   * this instead of `onSelect`, under `fixAriaLabel`.
   */
  onFix?: (() => void) | null;
  fixAriaLabel?: string;
  /** A switch the user may flip several of: choosing it leaves the menu open. */
  keepOpen?: boolean;
  /** After the menu closes, focus goes to the composer's text (not back to "+"). */
  focusComposer?: boolean;
  onSelect: () => void;
  /** A submenu's rows. */
  items?: ComposerMenuItem[];
};

/** A connector in the chat's "+" menu (plan 53): the service, and whether it is on. */
export type ConnectorSwitch = { id: string; name: string; logoHost: string | null; on: boolean };
