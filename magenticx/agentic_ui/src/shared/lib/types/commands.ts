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
 * pattern: `/workflow` first, `/research` and `/plan` later). While it is on,
 * a chip right of the composer's "+" names the agent that answers the next
 * message; its ✕ (or Backspace in an empty composer) calls `onExit`, and the
 * next message goes to the agent the composer had before.
 */
export type ComposerAgentMode = {
  /** The command that turned the mode on (`workflow`). */
  command: string;
  /** The agent that answers while the mode is on. */
  agentId: string;
  /** The agent's name on the chip ("Workflow builder"). */
  label: string;
  icon: LucideIcon;
  /** The composer's placeholder while the mode is on (else "Message <label>..."). */
  placeholder?: string;
  onExit: () => void;
};
