/**
 * Per-browser memory for how the user left the sidebar's sections.
 *
 * Deliberately outside the IndexedDB UI snapshot (`uiStateStorage.ts`): a
 * section's open/closed state is a one-bit layout preference that must be
 * known on the first paint, and adding it to the snapshot would mean a
 * version bump that discards every cached snapshot for no gain. Nothing
 * user-identifying is stored — only the literal "0" / "1", and the ids of the
 * chats whose nested conversations are folded and of the folded groups.
 */

/** The sections that are always there ("chats" is Recent), and the Get started card's lesson list. */
type SidebarSection = "pinned" | "chats" | "getStarted";

const sectionKey = (section: SidebarSection) => `mx_sidebar_${section}_open`;

/**
 * Whether a section is expanded; never set (or storage unavailable) reads as
 * `fallback` — open, but folded for the Get started card, which must not push
 * the chats off a short screen.
 */
export function loadSidebarSectionOpen(section: SidebarSection, fallback = true): boolean {
  try {
    const stored = localStorage.getItem(sectionKey(section));
    return stored === null ? fallback : stored !== "0";
  } catch {
    return fallback;
  }
}

export function saveSidebarSectionOpen(section: SidebarSection, open: boolean): void {
  try {
    localStorage.setItem(sectionKey(section), open ? "1" : "0");
  } catch {
    // localStorage unavailable — the state still holds for this document
  }
}

/** The most ids remembered in a list; the oldest are forgotten first (deleted ones go this way). */
const REMEMBERED_MAX = 200;

/** A list of ids kept under one key: what is folded, one by one. */
const idList = (key: string) => ({
  load: (): string[] => {
    try {
      const stored: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
      return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  },
  save: (ids: string[]): void => {
    try {
      localStorage.setItem(key, JSON.stringify(ids.slice(-REMEMBERED_MAX)));
    } catch {
      // localStorage unavailable — the state still holds for this document
    }
  },
});

/** The chats whose nested conversations are folded away. */
export const { load: loadFoldedChats, save: saveFoldedChats } = idList("mx_sidebar_folded_chats");
/** The user's own groups that are folded; one never seen here is open. */
export const { load: loadFoldedGroups, save: saveFoldedGroups } = idList("mx_sidebar_folded_groups");
