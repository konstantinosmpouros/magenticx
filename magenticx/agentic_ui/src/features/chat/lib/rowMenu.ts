// The look the sidebar's row menus share ("⋯" and right-click, on a chat and on
// a group), so they read as the same menu. The items carry `focus:` beside
// `data-[highlighted]:` so they replace the shared context-menu item's own focus
// fill instead of stacking on it (a Radix menu's highlighted item is also the
// focused one).
export const ROW_MENU_CONTENT =
  "z-50 w-max min-w-48 max-w-[calc(100vw-2rem)] rounded-xl border border-border bg-background p-1.5 text-sm text-foreground shadow-lg focus:outline-none";
export const ROW_MENU_ITEM =
  "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 text-sm text-foreground transition-colors focus:bg-muted focus:text-foreground data-[highlighted]:bg-muted data-[highlighted]:text-foreground focus-visible:outline-none data-[highlighted]:outline-none";
export const ROW_MENU_ITEM_DESTRUCTIVE =
  "flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 text-sm text-destructive transition-colors focus:bg-destructive/10 focus:text-destructive data-[highlighted]:bg-destructive/10 data-[highlighted]:text-destructive focus-visible:outline-none data-[highlighted]:outline-none";
export const ROW_MENU_ICON = "flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-transparent";
export const ROW_MENU_SEPARATOR = "mx-0 my-1 h-px bg-border/60";
