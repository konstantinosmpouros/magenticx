import { i18n } from "./i18n";

export type ShortcutId =
  | "sidebar.toggle"
  | "chat.new"
  | "search.open"
  | "composer.focus"
  | "attachments.open"
  | "dictation.start"
  | "agentPicker.open"
  | "private.toggle"
  | "profile.open"
  | "shortcuts.open"
  | "ui.escape"
  | "composer.send"
  | "composer.stop"
  | "composer.newline"
  | "composer.approvalMode"
  | "voice.mode";

export type ShortcutPlatform = "mac" | "win";

export type ShortcutCategory = "Workspace" | "Chat" | "Composer" | "Dismiss";

export type ShortcutScope = "Global" | "Contextual" | "Composer";

export type ShortcutCombo = {
  key: string;
  code?: string;
  meta?: boolean;
  ctrl?: boolean;
  shift?: boolean;
  alt?: boolean;
};

export type ShortcutDefinition = {
  id: ShortcutId;
  title: string;
  description: string;
  category: ShortcutCategory;
  scope: ShortcutScope;
  implementation: "global" | "local";
  allowInEditable?: boolean;
  /**
   * Run only after the focused UI had its say: the key reaches the open
   * dialog, menu, panel or the composer's own handler first, and this runs
   * only if none of them handled it (`defaultPrevented`). Escape needs it —
   * taken first, it would stop every surface from closing itself.
   */
  yieldsToFocusedUi?: boolean;
  combos: {
    mac: ShortcutCombo[];
    win: ShortcutCombo[];
  };
  labels: {
    mac: string;
    win: string;
  };
  availabilityNote?: string;
};

export type ShortcutRuntimeContext = {
  canTogglePrivateMode: boolean;
  /**
   * Whether the chat composer can take files now (its file input is mounted
   * and no dialog sits over it). Read at the key press: when it says no, the
   * file-picker keys are left alone — Ctrl+U then does what the browser does
   * (view source). Absent: always.
   */
  canOpenAttachments?: () => boolean;
};

export type ShortcutActionMap = Partial<Record<ShortcutId, () => void>>;

/**
 * The shortcuts as data. Their words (title, description, note) live in the
 * `common` catalogue (`lib.shortcuts.items.<id>`); `SHORTCUTS` below serves
 * them in the interface language.
 */
const SHORTCUT_DATA: Omit<ShortcutDefinition, "title" | "description" | "availabilityNote">[] = [
  {
    id: "sidebar.toggle",
    category: "Workspace",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      // Alt/Option + physical key (matched by `code`, not the produced character):
      // sidesteps the heavily browser-reserved Ctrl/Cmd combos and stays correct on
      // any keyboard layout. Use Left Alt — AltGr reports as Ctrl+Alt and won't match.
      mac: [{ key: "b", code: "KeyB", alt: true }],
      win: [{ key: "b", code: "KeyB", alt: true }],
    },
    labels: {
      mac: "Option+B",
      win: "Alt+B",
    },
  },
  {
    id: "chat.new",
    category: "Workspace",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "n", code: "KeyN", alt: true }],
      win: [{ key: "n", code: "KeyN", alt: true }],
    },
    labels: {
      mac: "Option+N",
      win: "Alt+N",
    },
  },
  {
    id: "search.open",
    category: "Workspace",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "k", code: "KeyK", alt: true }],
      win: [{ key: "k", code: "KeyK", alt: true }],
    },
    labels: {
      mac: "Option+K",
      win: "Alt+K",
    },
  },
  {
    id: "profile.open",
    category: "Workspace",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [
        { key: ",", code: "Comma", alt: true },
        { key: ".", code: "Period", alt: true },
      ],
      win: [
        { key: ",", code: "Comma", alt: true },
        { key: ".", code: "Period", alt: true },
      ],
    },
    labels: {
      mac: "Option+, or Option+.",
      win: "Alt+, or Alt+.",
    },
  },
  {
    id: "shortcuts.open",
    category: "Workspace",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "/", code: "Slash", alt: true }],
      win: [{ key: "/", code: "Slash", alt: true }],
    },
    labels: {
      mac: "Option+/",
      win: "Alt+/",
    },
  },
  {
    id: "composer.focus",
    category: "Chat",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "l", code: "KeyL", alt: true }],
      win: [{ key: "l", code: "KeyL", alt: true }],
    },
    labels: {
      mac: "Option+L",
      win: "Alt+L",
    },
  },
  {
    id: "attachments.open",
    category: "Chat",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      // Ctrl/Cmd+U first, as in Claude and the "+" menu's Upload hint. The
      // browser's own Ctrl+U (view source) is overridden only while the
      // composer can take files (`canOpenAttachments`); anywhere else the key
      // is not ours. Alt/Option+A ("A" for Attach) stays: Alt+U is swallowed
      // before the page sees it on some setups (an OS/app hotkey or a
      // keyboard-layout quirk), which is why it moved off "U".
      mac: [
        { key: "u", code: "KeyU", meta: true },
        { key: "a", code: "KeyA", alt: true },
      ],
      win: [
        { key: "u", code: "KeyU", ctrl: true },
        { key: "a", code: "KeyA", alt: true },
      ],
    },
    labels: {
      mac: "Cmd+U or Option+A",
      win: "Ctrl+U or Alt+A",
    },
  },
  {
    id: "dictation.start",
    category: "Chat",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "j", code: "KeyJ", alt: true }],
      win: [{ key: "j", code: "KeyJ", alt: true }],
    },
    labels: {
      mac: "Option+J",
      win: "Alt+J",
    },
  },
  {
    id: "agentPicker.open",
    category: "Chat",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "g", code: "KeyG", alt: true }],
      win: [{ key: "g", code: "KeyG", alt: true }],
    },
    labels: {
      mac: "Option+G",
      win: "Alt+G",
    },
  },
  {
    id: "private.toggle",
    category: "Chat",
    scope: "Contextual",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "p", code: "KeyP", alt: true }],
      win: [{ key: "p", code: "KeyP", alt: true }],
    },
    labels: {
      mac: "Option+P",
      win: "Alt+P",
    },
  },
  // The one Esc rule: Esc closes only the top-most overlay — an image or file
  // preview, Settings and the other modal panels, a side panel, a dialog,
  // sheet, popover or menu, the step wizard, the command bar — each closing
  // itself (Radix, our panels) or through `runActiveUiDismissal`. A routed
  // page (Automations, a workflow's builder or run view, Plugins, Agents,
  // Artifacts…) is never closed by Esc: no page listens for it, and with no
  // overlay open Esc only blurs the focused control. Leave a page by the
  // sidebar or Back.
  {
    id: "ui.escape",
    category: "Dismiss",
    scope: "Contextual",
    implementation: "global",
    allowInEditable: true,
    yieldsToFocusedUi: true,
    combos: {
      mac: [{ key: "escape" }],
      win: [{ key: "escape" }],
    },
    labels: {
      mac: "Esc",
      win: "Esc",
    },
  },
  {
    id: "voice.mode",
    category: "Chat",
    scope: "Global",
    implementation: "global",
    allowInEditable: true,
    combos: {
      mac: [{ key: "m", code: "KeyM", alt: true }],
      win: [{ key: "m", code: "KeyM", alt: true }],
    },
    labels: {
      mac: "Option+M",
      win: "Alt+M",
    },
  },
  {
    id: "composer.send",
    category: "Composer",
    scope: "Composer",
    implementation: "local",
    combos: {
      mac: [{ key: "enter" }, { key: "enter", meta: true }],
      win: [{ key: "enter" }, { key: "enter", ctrl: true }],
    },
    labels: {
      mac: "Enter or Cmd+Enter",
      win: "Enter or Ctrl+Enter",
    },
  },
  // In the message box Esc is Stop while an answer is being written
  // (ChatInputBar); with nothing to stop it falls through to "ui.escape".
  {
    id: "composer.stop",
    category: "Composer",
    scope: "Composer",
    implementation: "local",
    combos: {
      mac: [{ key: "escape" }],
      win: [{ key: "escape" }],
    },
    labels: {
      mac: "Esc",
      win: "Esc",
    },
  },
  {
    id: "composer.newline",
    category: "Composer",
    scope: "Composer",
    implementation: "local",
    combos: {
      mac: [{ key: "enter", shift: true }],
      win: [{ key: "enter", shift: true }],
    },
    labels: {
      mac: "Shift+Enter",
      win: "Shift+Enter",
    },
  },
  {
    id: "composer.approvalMode",
    category: "Composer",
    scope: "Composer",
    implementation: "local",
    combos: {
      mac: [{ key: "tab", shift: true }],
      win: [{ key: "tab", shift: true }],
    },
    labels: {
      mac: "Shift+Tab",
      win: "Shift+Tab",
    },
  },
];

/** The notes some shortcuts carry, by id: their catalogue keys. */
const SHORTCUT_NOTES: Partial<Record<ShortcutId, () => string>> = {
  "sidebar.toggle": () => i18n.t("common:lib.shortcuts.items.sidebar.toggle.note"),
  "attachments.open": () => i18n.t("common:lib.shortcuts.items.attachments.open.note"),
  "private.toggle": () => i18n.t("common:lib.shortcuts.items.private.toggle.note"),
};

export const SHORTCUTS: ShortcutDefinition[] = SHORTCUT_DATA.map((definition) => {
  const note = SHORTCUT_NOTES[definition.id];
  const translated: ShortcutDefinition = {
    ...definition,
    get title() {
      return i18n.t(`common:lib.shortcuts.items.${definition.id}.title`);
    },
    get description() {
      return i18n.t(`common:lib.shortcuts.items.${definition.id}.description`);
    },
  };
  if (note) {
    Object.defineProperty(translated, "availabilityNote", { enumerable: true, get: note });
  }
  return translated;
});

export function detectShortcutPlatform(): ShortcutPlatform {
  if (typeof navigator === "undefined") {
    return "win";
  }

  const platform = navigator.platform.toLowerCase();
  return platform.includes("mac") ? "mac" : "win";
}

export function getShortcutLabel(
  definition: ShortcutDefinition,
  platform: ShortcutPlatform,
): string {
  // The keys are glyphs; only the word between alternatives is translated.
  return definition.labels[platform].split(" or ").join(i18n.t("common:lib.shortcuts.or"));
}

/** The first of a shortcut's keys ("Ctrl+U" of "Ctrl+U or Alt+A"), for a menu row's hint. */
export function getPrimaryShortcutLabel(
  definition: ShortcutDefinition,
  platform: ShortcutPlatform,
): string {
  return definition.labels[platform].split(" or ")[0]!;
}

/** A shortcut's definition by id. */
export function getShortcut(id: ShortcutId): ShortcutDefinition | undefined {
  return SHORTCUTS.find((shortcut) => shortcut.id === id);
}

export function getGlobalShortcuts(): ShortcutDefinition[] {
  return SHORTCUTS.filter((shortcut) => shortcut.implementation === "global");
}
