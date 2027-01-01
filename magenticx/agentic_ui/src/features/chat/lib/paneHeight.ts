/**
 * How tall an opened pane of a tool (a file, a diff, a command, a text) gets
 * before it scrolls inside: one rule for the tool rows, the approval's record
 * and the approval card. Apart from the component so it is tested without a
 * layout engine.
 */

/** Marks the card a pane is in: the pane leaves room for the rest of it. */
export const CLIP_CARD = { "data-clip-card": "" } as const;
export const CLIP_CARD_SELECTOR = "[data-clip-card]";

/** From this width a window is a desktop's (Tailwind's `sm`). */
const PHONE_WIDTH = 640;
/** The share of the window's height a pane may take. */
const SHARE = 0.5;
const PHONE_SHARE = 0.4;
/** The share of the window a whole card with a pane in it may take: its head and its buttons stay on the screen. */
const CARD_SHARE = 0.7;
/** Never less than a few lines, even in a window with room for nothing. */
const LEAST_PX = 120;

/**
 * The most an open pane may take, in px. `around`: the height of the rest of
 * the card it is in (its head, its buttons, its other rows); null when it is in
 * the flow of the chat, where everything around it can be scrolled to.
 */
export function openPaneHeight(window: { width: number; height: number }, around: number | null): number {
  const share = window.height * (window.width < PHONE_WIDTH ? PHONE_SHARE : SHARE);
  const room = around === null ? share : window.height * CARD_SHARE - around;
  return Math.round(Math.max(LEAST_PX, Math.min(share, room)));
}
