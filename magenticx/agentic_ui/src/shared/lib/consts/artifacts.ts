/**
 * The Artifacts page's card previews: how many load at once, how early, and
 * at which size.
 *
 * Previews come from the bridge's thumbnail route, which bounds the work
 * itself (a small WebP of an image, the first 2 KB of a text file), so no file
 * is skipped for its size here. The bound on fetches in flight still keeps a
 * fast scroll from flooding the bridge.
 */

/** Preview fetches in flight at once; the rest wait their turn in scroll order. */
export const THUMBNAIL_MAX_PARALLEL = 3;

/** How far outside the scroll box a card starts loading, so it is usually ready on arrival. */
export const THUMBNAIL_ROOT_MARGIN = "320px 0px";

/** Longest edge asked for a grid card's picture (a card is a few hundred px wide; sharp on a 2x screen). */
export const THUMBNAIL_CARD_WIDTH = 480;

/** Longest edge asked for a list row's 48×36 tile (sharp at 2x). */
export const THUMBNAIL_ROW_WIDTH = 96;

/** The type every thumbnail's object URL carries: the route only ever answers WebP. */
export const THUMBNAIL_MIME = "image/webp";

/** Body lines a page snippet shows under its heading (the page clips and fades the rest). */
export const SNIPPET_BODY_LINES = 8;
