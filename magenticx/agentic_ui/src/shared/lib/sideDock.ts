/**
 * The side dock beside the chat: one slot on the right of the chat column
 * (`CanvasDock`), shared by the document canvas and the chat's own side
 * panels (Deep research's details). A side panel docked there sits at the
 * chat's level — no scrim, no focus trap — and narrows the chat instead of
 * covering it; opening one closes whatever else held the slot, the canvas
 * included. Where the chat cannot share its room (a phone, a narrow window:
 * the canvas's own rule), `canDock` is false and a panel opens as its
 * overlay sheet instead.
 *
 * A panel renders its content into `host` (a portal), so it keeps reading its
 * own live state where it lives in the message tree.
 */
import { createContext, useContext } from "react";

export type SideDock = {
  /** Whether a panel docks beside the chat now (false on a phone or in a narrow window). */
  canDock: boolean;
  /** The id of the panel holding the slot, or null. */
  openId: string | null;
  /**
   * The element the open panel renders into: null until the slot is laid out,
   * and still set while it slides out (the closing panel keeps its content).
   */
  host: HTMLElement | null;
  /**
   * Opens a panel in the slot (closing the canvas or another panel). The
   * anchor — what was clicked — keeps its place on screen as the chat narrows.
   */
  open: (id: string, anchor?: HTMLElement | null) => void;
  /** Closes the panel `id` (if it still holds the slot); the reading place stays. */
  close: (id: string) => void;
};

export const SideDockContext = createContext<SideDock | null>(null);

/** The side dock around this chat, or null outside one (a share, the agent map, a test). */
export function useSideDock(): SideDock | null {
  return useContext(SideDockContext);
}
