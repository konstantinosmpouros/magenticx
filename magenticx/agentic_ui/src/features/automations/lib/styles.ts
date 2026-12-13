/**
 * The Automations page's shared button classes — the page header, the empty
 * state, the error state, the rows and the schedule panel use the same pill
 * buttons, so they live here once (consts belong in lib/, not in a `*_parts/`
 * component file). Flat: no glow shadows (the uplift's style direction).
 */

/** The filled primary pill ("New schedule", "Create schedule"). */
export const PRIMARY_BUTTON =
  "inline-flex flex-shrink-0 items-center justify-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-[background-color,transform] [@media(hover:hover)]:hover:bg-primary/90 active:scale-[0.97] focus-ring disabled:pointer-events-none disabled:opacity-60 [@media(pointer:coarse)]:min-h-11";

/** The outlined secondary pill ("Try again"). */
// py-[7px]: with its 1px border it stands the 36px of PRIMARY_BUTTON beside it.
export const SECONDARY_BUTTON =
  "inline-flex items-center gap-1.5 rounded-full border border-border/70 px-4 py-[7px] text-sm font-medium text-foreground transition-colors focus-ring [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:min-h-11";

/**
 * A row's icon buttons (⋯, the quick Run): 36px with an invisible 44px hit area on
 * touch screens instead of a bigger box (desktop density kept on phones).
 */
export const ROW_ICON_BUTTON =
  "touch-hit inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,transform] [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hover:text-foreground active:scale-[0.94] focus-ring disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-[hsl(var(--hover-surface))] data-[state=open]:text-foreground";

/** A quiet text button (the panel's Cancel). */
export const GHOST_BUTTON =
  "inline-flex flex-shrink-0 items-center justify-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-foreground transition-[background-color,transform] [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] active:scale-[0.97] focus-ring disabled:pointer-events-none disabled:opacity-50 h-8 [@media(pointer:coarse)]:min-h-11";

/** A 36px icon-only button (a row's ⋯ menu, the panel's ×); 44px on touch. */
export const ICON_BUTTON =
  "inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded-xl text-muted-foreground transition-[background-color,color,transform] [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hover:text-foreground active:scale-[0.94] focus-ring disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-[hsl(var(--hover-surface))] data-[state=open]:text-foreground [@media(pointer:coarse)]:size-11";
