/**
 * ShortcutsTab — the list inside the Keyboard shortcuts modal: two quiet
 * sections (Workspace, Composer) of rows with a short plain name on the left
 * and the keys as key-caps on the right, filtered by the modal's search box.
 * Keys come from the shortcut registry (`shared/lib/shortcuts`), so the list
 * always matches what the app really handles; only the short display names,
 * the section each row sits in and the quiet notes live here.
 */
import { Fragment } from "react";

import {
  SHORTCUTS,
  getShortcutLabel,
  type ShortcutDefinition,
  type ShortcutId,
  type ShortcutPlatform,
} from "@/shared/lib/shortcuts";
import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { SoftPanel } from "@/shared/ui/surfaces";

type SectionName = "Workspace" | "Composer";

type RowMeta = { name: string; section: SectionName };

/**
 * Short name + section per shortcut, in display order (object key order). A
 * `Record` over every id, so a new registry entry fails the typecheck until it
 * is placed here.
 */
const ROWS: Record<ShortcutId, RowMeta> = {
  "sidebar.toggle": { name: "Toggle sidebar", section: "Workspace" },
  "chat.new": { name: "New chat", section: "Workspace" },
  "search.open": { name: "Search", section: "Workspace" },
  "profile.open": { name: "Settings", section: "Workspace" },
  "shortcuts.open": { name: "This list", section: "Workspace" },
  "ui.escape": { name: "Close what's on top", section: "Workspace" },
  "composer.focus": { name: "Focus the message box", section: "Composer" },
  "attachments.open": { name: "Attach files", section: "Composer" },
  "dictation.start": { name: "Dictate", section: "Composer" },
  "voice.mode": { name: "Voice mode", section: "Composer" },
  "agentPicker.open": { name: "Pick an agent", section: "Composer" },
  "private.toggle": { name: "Private chat", section: "Composer" },
  "composer.send": { name: "Send", section: "Composer" },
  "composer.newline": { name: "New line", section: "Composer" },
  "composer.approvalMode": { name: "Switch approvals", section: "Composer" },
};

const SECTIONS: SectionName[] = ["Workspace", "Composer"];

/** Quiet lines shown under the list while their shortcut is in view. */
const NOTES: Partial<Record<ShortcutId, string>> = {
  "sidebar.toggle": "In Firefox, Alt+B also opens the bookmarks menu.",
  "private.toggle": "Private chat works only while its toggle is showing.",
  "attachments.open": "Ctrl+U (Cmd+U on a Mac) attaches files only while the message box is showing; elsewhere it is the browser's.",
};

const ESCAPE_HELP =
  "Closes the top thing first: image preview, a panel, the agent picker, a menu, then message editing. It never stops an answer or dictation.";

/** Spoken names for keys a screen reader would otherwise skip or misread. */
const SPOKEN_KEYS: Record<string, string> = {
  ",": "comma",
  ".": "period",
  "/": "slash",
  Esc: "Escape",
};

const BY_ID = new Map(SHORTCUTS.map((shortcut) => [shortcut.id, shortcut]));

/** "Alt+, or Alt+." → [["Alt", ","], ["Alt", "."]]. */
function splitCombos(label: string): string[][] {
  return label.split(" or ").map((combo) => combo.split("+").filter(Boolean));
}

function spokenCombos(combos: string[][]): string {
  return combos.map((keys) => keys.map((key) => SPOKEN_KEYS[key] ?? key).join(" plus ")).join(" or ");
}

function matches(shortcut: ShortcutDefinition, meta: RowMeta, needle: string): boolean {
  if (!needle) return true;
  return [meta.name, shortcut.title, shortcut.description].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

function KeyCaps({ label }: { label: string }) {
  const combos = splitCombos(label);
  return (
    <span
      role="group"
      aria-label={spokenCombos(combos)}
      className="flex shrink-0 flex-wrap items-center justify-end gap-x-1 gap-y-1"
    >
      {combos.map((keys, comboIndex) => (
        <Fragment key={keys.join("+")}>
          {comboIndex > 0 ? (
            <span aria-hidden className="px-0.5 text-[11px] text-muted-foreground/70">
              or
            </span>
          ) : null}
          <span aria-hidden className="inline-flex items-center gap-0.5">
            {keys.map((key, keyIndex) => (
              <Fragment key={`${key}-${keyIndex}`}>
                {keyIndex > 0 ? <span className="text-[11px] text-muted-foreground/60">+</span> : null}
                <kbd className="inline-flex h-6 min-w-6 items-center justify-center rounded-md bg-muted px-1.5 font-sans text-xs font-medium text-foreground/90">
                  {key}
                </kbd>
              </Fragment>
            ))}
          </span>
        </Fragment>
      ))}
    </span>
  );
}

type ShortcutsTabProps = {
  platform: ShortcutPlatform;
  /** The modal's search text; matched against name, title and description. */
  query: string;
};

export default function ShortcutsTab({ platform, query }: ShortcutsTabProps) {
  const needle = query.trim().toLowerCase();

  const sections = SECTIONS.map((section) => ({
    section,
    rows: (Object.entries(ROWS) as [ShortcutId, RowMeta][]).flatMap(([id, meta]) => {
      const shortcut = BY_ID.get(id);
      if (!shortcut || meta.section !== section || !matches(shortcut, meta, needle)) return [];
      return [{ id, meta, shortcut }];
    }),
  })).filter(({ rows }) => rows.length > 0);

  const notes = sections.flatMap(({ rows }) => rows.flatMap(({ id }) => (NOTES[id] ? [NOTES[id]] : [])));

  if (sections.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        No shortcut matches “{query.trim()}”.
      </p>
    );
  }

  return (
    <div className="space-y-6">
      {sections.map(({ section, rows }) => (
        <section key={section} aria-labelledby={`shortcuts-${section}`} className="space-y-2">
          <h4
            id={`shortcuts-${section}`}
            className="text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground"
          >
            {section}
          </h4>
          <SoftPanel className="divide-y divide-border/40 overflow-hidden">
            {rows.map(({ id, meta, shortcut }) => (
              <div key={id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="text-[13.5px] font-medium text-foreground">{meta.name}</span>
                  {id === "ui.escape" ? (
                    <HelpTip label={meta.name} contentClassName={PREMIUM_MENU_CLASS}>
                      <p>{ESCAPE_HELP}</p>
                    </HelpTip>
                  ) : null}
                </span>
                <KeyCaps label={getShortcutLabel(shortcut, platform)} />
              </div>
            ))}
          </SoftPanel>
        </section>
      ))}
      {notes.length > 0 ? (
        <div className="space-y-1">
          {notes.map((note) => (
            <p key={note} className="text-xs text-muted-foreground">
              {note}
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}
