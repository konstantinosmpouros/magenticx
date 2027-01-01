/**
 * Live pages: the URL of an open one, and what a version's id may look like.
 * The open page rides in the conversation's URL as `?page=<versionId>`, so a
 * reload opens it again; the address the page itself is served at never does.
 */

/** The search parameter that holds the open page's version. */
export const LIVE_PAGE_PARAM = "page";

/** A version's id: a uuid. Checked before it goes into a request, since a URL can be edited by hand. */
export const LIVE_PAGE_VERSION_ID = /^[0-9A-Za-z-]{8,64}$/;

/** The path every page is served under. Nothing else is ever loaded in a page's frame. */
export const LIVE_PAGE_ADDRESS = /^\/api\/v1\/pages\/live\/[^/?#]+\/[^?#]+$/;

/** The longest text a page may put in the message box. */
export const LIVE_PAGE_TEXT_LIMIT = 4000;

/** How much of a page's own error message, and of the name of the file it was in, is ever shown. */
export const LIVE_PAGE_ERROR_LIMITS = { message: 200, file: 80 } as const;

/** The longest request in the ask bar: one line to the agent, as in the canvas. */
export const LIVE_PAGE_ASK_LIMIT = 2000;

/** What a part of a page can be. Each has a word in the seven languages (`livepages:ask.kind`). */
export const PAGE_ELEMENT_KINDS = [
  "button",
  "link",
  "image",
  "icon",
  "chart",
  "field",
  "heading",
  "text",
  "table",
  "list",
  "section",
  "other",
] as const;

/** The bounds of what a message says about a page (the bridge's `MessageIn.pageAsk`). */
export const PAGE_ASK_LIMITS = {
  title: 200,
  file: 300,
  section: 200,
  inView: 6,
  heading: 120,
  label: 200,
  path: 400,
  html: 400,
} as const;
