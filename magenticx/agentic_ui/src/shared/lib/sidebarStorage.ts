/**
 * Per-browser memory for how the user left the sidebar's sections.
 *
 * Deliberately outside the IndexedDB UI snapshot (`uiStateStorage.ts`): a
 * section's open/closed state is a one-bit layout preference that must be
 * known on the first paint, and adding it to the snapshot would mean a
 * version bump that discards every cached snapshot for no gain. Nothing
 * user-identifying is stored — only the literal "0" / "1".
 */

/** The folding sections: the chat lists, and the Get started card's lesson list. */
export type SidebarSection = "workflows" | "pinned" | "chats" | "getStarted";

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
