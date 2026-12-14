/**
 * The rows of the composer's "+" menu (Claude-style: icon, label, a shortcut
 * or check on the right) — the pure config, no React. The menu
 * (`ComposerPlusMenu`) renders whatever this returns, so a new row (Research,
 * files, artifacts, a submenu) is one more entry here.
 */
import { Paperclip, SquareSlash, Workflow } from "lucide-react";

import {
  getPrimaryShortcutLabel,
  getShortcut,
  type ShortcutPlatform,
} from "@/shared/lib/shortcuts";
import type { ComposerMenuItem, ComposerModeToggle, SlashCommand } from "@/shared/lib/types";

import { WORKFLOW_COMMAND } from "@/features/chat/lib/workflowBuilds";

export type ComposerMenuOptions = {
  platform: ShortcutPlatform;
  /** Opens the file picker. */
  onUpload: () => void;
  /** The Workflow builder's mode — the chip's state — or null where there is none. */
  workflow: ComposerModeToggle | null;
  /**
   * The slash commands the agent offers, or null where the "/" menu is off
   * (voice mode): Commands is then unavailable, and so is switching the
   * Workflow builder on without `/workflow` in the list.
   */
  commands: SlashCommand[] | null;
  /** Opens the "/" menu, as typing "/" does. */
  onCommands: () => void;
};

/** Why the Workflow row cannot be switched on, or null. */
function workflowUnavailable(workflow: ComposerModeToggle, commands: SlashCommand[] | null): string | null {
  // Off is always allowed: the chip's ✕ does the same.
  if (workflow.on) return null;
  if (workflow.unavailableReason) return workflow.unavailableReason;
  const command = commands?.find((entry) => entry.name === WORKFLOW_COMMAND);
  if (!command) return "Not offered for this agent";
  return command.available ? null : (command.unavailableReason ?? "Not available right now");
}

export function composerMenuItems({
  platform,
  onUpload,
  workflow,
  commands,
  onCommands,
}: ComposerMenuOptions): ComposerMenuItem[] {
  const upload = getShortcut("attachments.open");
  const uploadHint = upload ? getPrimaryShortcutLabel(upload, platform) : null;
  const items: ComposerMenuItem[] = [
    {
      id: "upload",
      icon: Paperclip,
      label: "Upload files",
      ariaLabel: "Upload files",
      kind: "action",
      hint: uploadHint,
      keyShortcuts: platform === "mac" ? "Meta+U" : "Control+U",
      onSelect: onUpload,
    },
  ];
  if (workflow) {
    items.push({
      id: "workflow",
      icon: Workflow,
      label: "Workflow",
      ariaLabel: "Workflow builder",
      kind: "toggle",
      checked: workflow.on,
      disabledReason: workflowUnavailable(workflow, commands),
      focusComposer: true,
      onSelect: workflow.toggle,
    });
  }
  items.push({
    id: "commands",
    icon: SquareSlash,
    label: "Commands",
    ariaLabel: "Slash commands",
    kind: "action",
    hint: "/",
    disabledReason: commands?.length ? null : "No commands for this agent",
    focusComposer: true,
    onSelect: onCommands,
  });
  return items;
}
