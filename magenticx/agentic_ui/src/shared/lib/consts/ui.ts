/**
 * Shared display + layout constants used across the profile/settings surfaces.
 */
import type { CodeTokenKind } from "../types/ui";

/**
 * The theme colour of each code token kind in a read-only code view
 * (`shared/ui/code-view`): the theme's own tokens, so a code block reads the
 * same in light and dark (the app's highlight.js stylesheet is a dark one).
 * Shared by the agent builder's YAML and the Plugins page's `mcp.json`.
 */
export const CODE_TOKEN_CLASS: Record<CodeTokenKind, string> = {
  key: "text-primary",
  string: "text-[hsl(var(--success))]",
  scalar: "text-[hsl(var(--warning))]",
  comment: "italic text-muted-foreground",
  punct: "text-muted-foreground",
  text: "text-foreground",
};

// Profile panel — shared display + layout constants.
export const NA = "N/A";

// Skills tab catalog search: how many ranked results to show for a query, and
// how many to show as an alphabetical browse slice when there is no query.
export const CATALOG_RESULT_LIMIT = 10;
export const CATALOG_BROWSE_LIMIT = 6;
// The search runs server-side, so keystrokes are coalesced before a request:
// long enough to skip the intermediate words of a fast typist, short enough
// that results still feel live.
export const CATALOG_SEARCH_DEBOUNCE_MS = 250;

// Below this viewport width the profile sidebar collapses into the compact
// horizontal mobile nav.
export const MOBILE_PROFILE_NAV_BREAKPOINT = 640;

/**
 * The standard interactive surface for icon buttons, menu triggers and rails.
 *
 * A plain string of real Tailwind utilities, NOT a custom CSS class. That
 * distinction is the whole point: these are almost always merged with a
 * component's own `hover:bg-*` via `cn()`, and `tailwind-merge` can only drop
 * the losing duplicate if it recognises both sides as the same utility group. A
 * previous attempt extracted this into a `@layer components` class, which
 * tailwind-merge cannot classify — so a component's internal `hover:bg-accent`
 * stopped being de-duplicated and won on layer order, silently removing the
 * hover state from the branch arrows.
 *
 * Interpolate it into the class string; do not wrap it in a class of its own.
 */
export const INTERACTIVE_SURFACE =
  "hover:bg-[hsl(var(--hover-surface))] active:bg-[hsl(var(--hover-surface-strong))] focus-visible:bg-[hsl(var(--hover-surface-strong))]";

/** Same, without the focus-visible fill — for controls that own their focus ring. */
export const INTERACTIVE_SURFACE_QUIET =
  "hover:bg-[hsl(var(--hover-surface))] active:bg-[hsl(var(--hover-surface-strong))]";

/** The time picker's hour column: 00–23 (the app shows 24-hour times everywhere). */
export const TIME_PICKER_HOURS: readonly number[] = Array.from({ length: 24 }, (_, hour) => hour);

/** The time picker's minute column steps by this; a value off the step is added to the column. */
export const TIME_PICKER_MINUTE_STEP = 5;

/**
 * The time a date-and-time picker fills in when only its date is picked, so
 * the value is complete at once (a one-off schedule's usual morning start).
 */
export const DEFAULT_PICKER_TIME = "09:00";

/**
 * The attributes of a field that takes an API key or another secret: an API
 * key is not the user's password, so browsers and password managers
 * (1Password, LastPass, Bitwarden) should neither offer nor keep it, and it is
 * never auto-corrected or spell-checked.
 */
export const SECRET_INPUT_PROPS = {
  autoComplete: "new-password",
  autoCapitalize: "off",
  autoCorrect: "off",
  spellCheck: false,
  "data-1p-ignore": "",
  "data-lpignore": "true",
  "data-bwignore": "",
} as const;

/**
 * Markdown inside a tool step or an approval detail is a preview, not a page:
 * small text and headings. Shared by the chat's step views and the approval
 * summaries so a brief or a memory reads the same in both.
 */
export const COMPACT_MARKDOWN =
  "text-xs [&_h1]:text-sm [&_h2]:text-sm [&_h3]:text-xs [&_h4]:text-xs [&_:is(h1,h2,h3,h4)]:font-semibold [&_:is(h1,h2,h3,h4)]:mb-1 [&_:is(h1,h2,h3,h4)]:mt-2";
