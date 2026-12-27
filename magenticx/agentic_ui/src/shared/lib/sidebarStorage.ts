/**
 * Per-browser memory for how the user left the sidebar's sections.
 *
 * Deliberately outside the IndexedDB UI snapshot (`uiStateStorage.ts`): a
 * section's open/closed state is a one-bit layout preference that must be
 * known on the first paint, and adding it to the snapshot would mean a
 * version bump that discards every cached snapshot for no gain. Nothing
 * user-identifying is stored — only the literal "0" / "1", and the ids of the
 * chats whose nested conversations are folded.
 */

/** The folding sections: the chat lists, and the Get started card's lesson list. */
type SidebarSection = "workflows" | "pinned" | "chats" | "getStarted";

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

const FOLDED_CHATS_KEY = "mx_sidebar_folded_chats";
/** The most folded chats remembered; the oldest are forgotten first (deleted ones go this way). */
const FOLDED_CHATS_MAX = 200;

/** The chats whose nested conversations are folded away, by id. */
export function loadFoldedChats(): string[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(FOLDED_CHATS_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function saveFoldedChats(ids: string[]): void {
  try {
    localStorage.setItem(FOLDED_CHATS_KEY, JSON.stringify(ids.slice(-FOLDED_CHATS_MAX)));
  } catch {
    // localStorage unavailable — the state still holds for this document
  }
}
