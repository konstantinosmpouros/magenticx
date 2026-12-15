/**
 * The rows of the composer's "+" menu (Claude-style: icon, label, a shortcut
 * or check on the right) — the pure config, no React. The menu
 * (`ComposerPlusMenu`) renders whatever this returns, so a new row (Research,
 * files, artifacts, a submenu) is one more entry here. Labels come from the
 * caller's `t` (the "chat" namespace), so they follow the interface language.
 */
import type { TFunction } from "i18next";
import { Paperclip, SquareSlash, Workflow } from "lucide-react";

import {
  getPrimaryShortcutLabel,
  getShortcut,
  type ShortcutPlatform,
} from "@/shared/lib/shortcuts";
import type { ComposerMenuItem, ComposerModeToggle, SlashCommand } from "@/shared/lib/types";

import { WORKFLOW_COMMAND } from "@/features/chat/lib/workflowBuilds";

export type ComposerMenuOptions = {
  /** The composer's translator: the rows are built at render, in the language on screen. */
  t: TFunction<"chat">;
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
function workflowUnavailable(
  t: TFunction<"chat">,
  workflow: ComposerModeToggle,
  commands: SlashCommand[] | null,
): string | null {
  // Off is always allowed: the chip's ✕ does the same.
  if (workflow.on) return null;
  if (workflow.unavailableReason) return workflow.unavailableReason;
  const command = commands?.find((entry) => entry.name === WORKFLOW_COMMAND);
  if (!command) return t("composer.plus.notOffered");
  return command.available ? null : (command.unavailableReason ?? t("composer.plus.notAvailable"));
}

export function composerMenuItems({
  t,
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
      label: t("composer.plus.upload"),
      ariaLabel: t("composer.plus.upload"),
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
      label: t("composer.plus.workflow"),
      ariaLabel: t("composer.plus.workflowAria"),
      kind: "toggle",
      checked: workflow.on,
      disabledReason: workflowUnavailable(t, workflow, commands),
      focusComposer: true,
      onSelect: workflow.toggle,
    });
  }
  items.push({
    id: "commands",
    icon: SquareSlash,
    label: t("composer.plus.commands"),
    ariaLabel: t("composer.plus.commandsAria"),
    kind: "action",
    hint: "/",
    disabledReason: commands?.length ? null : t("composer.plus.noCommands"),
    focusComposer: true,
    onSelect: onCommands,
  });
  return items;
}
