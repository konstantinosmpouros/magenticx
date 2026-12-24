/**
 * The rows of the composer's "+" menu (Claude-style: icon, label, a shortcut
 * or check on the right) — the pure config, no React. The menu
 * (`ComposerPlusMenu`) renders whatever this returns, so a new row (files,
 * artifacts, a submenu) is one more entry here; every agent-command mode
 * (Deep research, Workflow) is a toggle row drawn from its `ComposerModeToggle`. Labels come from the
 * caller's `t` (the "chat" namespace), so they follow the interface language.
 */
import type { TFunction } from "i18next";
import { Paperclip, Plug, Settings2, SquareSlash } from "lucide-react";

import {
  getPrimaryShortcutLabel,
  getShortcut,
  type ShortcutPlatform,
} from "@/shared/lib/shortcuts";
import type { ConnectorSwitch, ComposerMenuItem, ComposerModeToggle, SlashCommand } from "@/shared/lib/types";

export type ComposerMenuOptions = {
  /** The composer's translator: the rows are built at render, in the language on screen. */
  t: TFunction<"chat">;
  platform: ShortcutPlatform;
  /** Opens the file picker. */
  onUpload: () => void;
  /** The user's connectors (plan 53), or null where the menu offers none. */
  connectors: ConnectorSwitch[] | null;
  onToggleConnector: (serverId: string) => void;
  /** Opens Plugins on the connectors. */
  onManageConnectors: () => void;
  /** A phone: a side menu has no room, so the connectors sit in the menu itself. */
  compact: boolean;
  /** The agent-command modes (Deep research, Workflow) — the chip's state — in menu order. */
  modes: ComposerModeToggle[];
  /**
   * The slash commands the agent offers, or null where the "/" menu is off
   * (voice mode): Commands is then unavailable, and so is switching a mode
   * on without its command in the list.
   */
  commands: SlashCommand[] | null;
  /** Opens the "/" menu, as typing "/" does. */
  onCommands: () => void;
  /** Opens Plugins, where a web search server is connected: Deep research's row then leads there. */
  onConnectWebSearch?: (() => void) | null;
};

/** Why a mode's row cannot be switched on, or null. */
function modeUnavailable(
  t: TFunction<"chat">,
  mode: ComposerModeToggle,
  commands: SlashCommand[] | null,
): string | null {
  // Off is always allowed: the chip's ✕ does the same.
  if (mode.on) return null;
  if (mode.unavailableReason) return mode.unavailableReason;
  const command = commands?.find((entry) => entry.name === mode.command);
  if (!command) return t("composer.plus.notOffered");
  if (command.available) return null;
  // A reason the app words itself, so it follows the interface language.
  if (command.unavailableCode === "web_search") return t("composer.plus.needsWebSearch");
  return command.unavailableReason ?? t("composer.plus.notAvailable");
}

/** Whether a mode's command is off only for want of a web search server (plan 06). */
function needsWebSearch(mode: ComposerModeToggle, commands: SlashCommand[] | null): boolean {
  const command = commands?.find((entry) => entry.name === mode.command);
  return Boolean(command && !command.available && command.unavailableCode === "web_search");
}

/**
 * The connectors' part of the menu: a submenu with a switch per connector and
 * the way to manage them; on a phone the switches themselves; and, with none
 * connected yet, one row that opens the page where they are connected.
 */
function connectorRows({
  t,
  connectors,
  onToggleConnector,
  onManageConnectors,
  compact,
}: Pick<ComposerMenuOptions, "t" | "onToggleConnector" | "onManageConnectors" | "compact"> & {
  connectors: ConnectorSwitch[];
}): ComposerMenuItem[] {
  const manage = (label: string): ComposerMenuItem => ({
    id: "manage-connectors",
    icon: connectors.length ? Settings2 : Plug,
    label,
    ariaLabel: t("composer.plus.manageConnectors"),
    kind: "action",
    onSelect: onManageConnectors,
  });
  if (!connectors.length) return [manage(t("composer.plus.connectors"))];
  const rows = connectors.map(
    (connector): ComposerMenuItem => ({
      id: `connector-${connector.id}`,
      icon: Plug,
      logo: { host: connector.logoHost, name: connector.name },
      label: connector.name,
      ariaLabel: t("composer.plus.connectorAria", { name: connector.name }),
      kind: "toggle",
      checked: connector.on,
      keepOpen: true,
      onSelect: () => onToggleConnector(connector.id),
    }),
  );
  if (compact) return rows;
  return [
    {
      id: "connectors",
      icon: Plug,
      label: t("composer.plus.connectors"),
      ariaLabel: t("composer.plus.connectorsAria"),
      kind: "submenu",
      items: [...rows, manage(t("composer.plus.manageConnectors"))],
      onSelect: () => undefined,
    },
  ];
}

export function composerMenuItems({
  t,
  platform,
  onUpload,
  connectors,
  onToggleConnector,
  onManageConnectors,
  compact,
  modes,
  commands,
  onCommands,
  onConnectWebSearch,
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
  if (connectors) items.push(...connectorRows({ t, connectors, onToggleConnector, onManageConnectors, compact }));
  for (const mode of modes) {
    const fixable =
      !mode.on && !mode.unavailableReason && Boolean(onConnectWebSearch) && needsWebSearch(mode, commands);
    items.push({
      id: mode.command,
      icon: mode.icon,
      label: mode.label,
      ariaLabel: mode.ariaLabel,
      kind: "toggle",
      checked: mode.on,
      disabledReason: modeUnavailable(t, mode, commands),
      ...(fixable ? { onFix: onConnectWebSearch, fixAriaLabel: t("composer.plus.connectWebSearchAria", { label: mode.label }) } : {}),
      focusComposer: true,
      onSelect: mode.toggle,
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
