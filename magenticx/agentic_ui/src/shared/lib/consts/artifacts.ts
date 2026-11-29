/**
 * The Artifacts page's image thumbnails: how many load at once, how early,
 * and which images are too big to load as a thumbnail at all.
 *
 * There is no server-side thumbnail route yet, so a thumbnail is the whole
 * image through the download route; these limits keep a page of photos from
 * flooding the bridge or the browser's memory.
 */

/** Image fetches in flight at once; the rest wait their turn in scroll order. */
export const THUMBNAIL_MAX_PARALLEL = 3;

/** How far outside the scroll box a card starts loading, so it is usually ready on arrival. */
export const THUMBNAIL_ROOT_MARGIN = "320px 0px";

/** Images above this size show their type preview instead: a thumbnail would download all of it. */
export const THUMBNAIL_MAX_BYTES = 8 * 1024 * 1024;

/** Text files above this size keep their icon tile: a page snippet would download all of it. */
export const SNIPPET_MAX_BYTES = 2 * 1024 * 1024;

/** How much of a text file's head is decoded for its page snippet. */
export const SNIPPET_READ_BYTES = 2048;

/** Body lines a page snippet shows under its heading (the page clips and fades the rest). */
export const SNIPPET_BODY_LINES = 8;
