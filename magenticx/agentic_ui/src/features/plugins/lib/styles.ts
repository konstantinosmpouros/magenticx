/**
 * Class strings the Plugins page's MCP parts share.
 */

/**
 * An invisible hit area around a compact control: a 36px button grows to a
 * 44px touch target without growing on screen (phone density stays).
 */
export const TOUCH_HIT = "relative after:absolute after:-inset-1 after:content-['']";

/** The same for a 32px control: 6px of slop each way makes 44px. */
export const TOUCH_HIT_SM = "relative after:absolute after:-inset-1.5 after:content-['']";

/** A small outlined toolbar pill (Copy, Download, Edit JSON) as a plain button's classes. */
export const TOOLBAR_PILL =
  "inline-flex h-8 items-center gap-1.5 rounded-full border border-border/70 bg-background px-3 text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:cursor-not-allowed disabled:opacity-50 [&_svg]:size-3.5";

/** The page's pill button shape: compact, rounded, bold, with a press scale. */
export const PILL_BUTTON =
  "h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold transition-[background-color,transform] active:scale-[0.97] motion-reduce:transition-none";
