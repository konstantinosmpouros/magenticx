/**
 * ShortcutsTab — the list inside the Keyboard shortcuts modal: two quiet
 * sections (Workspace, Composer) of rows with a short plain name on the left
 * and the keys as key-caps on the right, filtered by the modal's search box.
 * Keys come from the shortcut registry (`shared/lib/shortcuts`), so the list
 * always matches what the app really handles; only the short display names,
 * the section each row sits in and the quiet notes live here, as "settings"
 * catalogue keys resolved at render.
 */
import { Fragment } from "react";
import type { ParseKeys, TFunction } from "i18next";
import { useTranslation } from "react-i18next";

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

type SettingsKey = ParseKeys<"settings">;

type SectionName = "workspace" | "composer";

type RowMeta = { name: SettingsKey; section: SectionName };

/**
 * Short name + section per shortcut, in display order (object key order). A
 * `Record` over every id, so a new registry entry fails the typecheck until it
 * is placed here.
 */
const ROWS: Record<ShortcutId, RowMeta> = {
  "sidebar.toggle": { name: "shortcuts.rows.sidebarToggle", section: "workspace" },
  "chat.new": { name: "shortcuts.rows.chatNew", section: "workspace" },
  "search.open": { name: "shortcuts.rows.searchOpen", section: "workspace" },
  "profile.open": { name: "shortcuts.rows.profileOpen", section: "workspace" },
  "shortcuts.open": { name: "shortcuts.rows.shortcutsOpen", section: "workspace" },
  "ui.escape": { name: "shortcuts.rows.escape", section: "workspace" },
  "composer.focus": { name: "shortcuts.rows.composerFocus", section: "composer" },
  "attachments.open": { name: "shortcuts.rows.attach", section: "composer" },
  "dictation.start": { name: "shortcuts.rows.dictate", section: "composer" },
  "voice.mode": { name: "shortcuts.rows.voice", section: "composer" },
  "agentPicker.open": { name: "shortcuts.rows.agentPicker", section: "composer" },
  "private.toggle": { name: "shortcuts.rows.private", section: "composer" },
  "composer.send": { name: "shortcuts.rows.send", section: "composer" },
  "composer.stop": { name: "shortcuts.rows.stop", section: "composer" },
  "composer.newline": { name: "shortcuts.rows.newline", section: "composer" },
  "composer.approvalMode": { name: "shortcuts.rows.approvals", section: "composer" },
};

const SECTIONS: SectionName[] = ["workspace", "composer"];

const SECTION_TITLES: Record<SectionName, SettingsKey> = {
  workspace: "shortcuts.sections.workspace",
  composer: "shortcuts.sections.composer",
};

/** Quiet lines shown under the list while their shortcut is in view. */
const NOTES: Partial<Record<ShortcutId, SettingsKey>> = {
  "sidebar.toggle": "shortcuts.notes.sidebarToggle",
  "private.toggle": "shortcuts.notes.private",
  "attachments.open": "shortcuts.notes.attach",
};

/** Spoken names for keys a screen reader would otherwise skip or misread. */
const SPOKEN_KEYS: Record<string, SettingsKey> = {
  ",": "shortcuts.keys.comma",
  ".": "shortcuts.keys.period",
  "/": "shortcuts.keys.slash",
  Esc: "shortcuts.keys.escape",
};

const BY_ID = new Map(SHORTCUTS.map((shortcut) => [shortcut.id, shortcut]));

/** "Alt+, or Alt+." → [["Alt", ","], ["Alt", "."]]. The registry's labels use " or " between combos. */
function splitCombos(label: string): string[][] {
  return label.split(" or ").map((combo) => combo.split("+").filter(Boolean));
}

function spokenCombos(combos: string[][], t: TFunction<"settings">): string {
  const plus = ` ${t("shortcuts.plus")} `;
  const or = ` ${t("shortcuts.or")} `;
  return combos
    .map((keys) => keys.map((key) => (SPOKEN_KEYS[key] ? t(SPOKEN_KEYS[key]) : key)).join(plus))
    .join(or);
}

function matches(shortcut: ShortcutDefinition, name: string, needle: string): boolean {
  if (!needle) return true;
  return [name, shortcut.title, shortcut.description].some((text) =>
    text.toLowerCase().includes(needle),
  );
}

function KeyCaps({ label }: { label: string }) {
  const { t } = useTranslation("settings");
  const combos = splitCombos(label);
  return (
    <span
      role="group"
      aria-label={spokenCombos(combos, t)}
      className="flex shrink-0 flex-wrap items-center justify-end gap-x-1 gap-y-1"
    >
      {combos.map((keys, comboIndex) => (
        <Fragment key={keys.join("+")}>
          {comboIndex > 0 ? (
            <span aria-hidden className="px-0.5 text-[11px] text-muted-foreground/70">
              {t("shortcuts.or")}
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
  const { t } = useTranslation("settings");
  const needle = query.trim().toLowerCase();

  const sections = SECTIONS.map((section) => ({
    section,
    rows: (Object.entries(ROWS) as [ShortcutId, RowMeta][]).flatMap(([id, meta]) => {
      const shortcut = BY_ID.get(id);
      if (!shortcut || meta.section !== section || !matches(shortcut, t(meta.name), needle)) return [];
      return [{ id, meta, shortcut }];
    }),
  })).filter(({ rows }) => rows.length > 0);

  const notes = sections.flatMap(({ rows }) =>
    rows.flatMap(({ id }) => {
      const note = NOTES[id];
      return note ? [t(note)] : [];
    }),
  );

  if (sections.length === 0) {
    return (
      <p className="py-6 text-center text-sm text-muted-foreground">
        {t("shortcuts.noMatch", { query: query.trim() })}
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
            {t(SECTION_TITLES[section])}
          </h4>
          <SoftPanel className="divide-y divide-border/40 overflow-hidden">
            {rows.map(({ id, meta, shortcut }) => (
              <div key={id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span className="flex min-w-0 items-center gap-2">
                  <span className="text-[13.5px] font-medium text-foreground">{t(meta.name)}</span>
                  {id === "ui.escape" ? (
                    <HelpTip label={t(meta.name)} contentClassName={PREMIUM_MENU_CLASS}>
                      <p>{t("shortcuts.escapeHelp")}</p>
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
