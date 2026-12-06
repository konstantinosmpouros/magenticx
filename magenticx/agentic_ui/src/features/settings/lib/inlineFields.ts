/**
 * The classes of the fields that open inside a Settings → Providers row (a
 * provider's key, a new custom server): one pill with its buttons inside, and
 * the "+ …" links that unfold an optional field. Shared so both rows match.
 */

/** The row's pill field: Save (and ✕) sit inside it. */
export const PILL_FIELD =
  "flex h-9 min-w-0 items-center gap-1 rounded-full border bg-transparent pl-3.5 pr-1 transition-colors focus-within:ring-2 focus-within:ring-ring/40";
export const PILL_INPUT =
  "h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:font-sans placeholder:text-muted-foreground/70 disabled:opacity-60";
/** "+ Workspace ID": an optional field, folded until asked for. */
export const ADD_LINK =
  "relative inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-ring after:absolute after:-inset-y-2.5 after:inset-x-0 after:content-['']";
