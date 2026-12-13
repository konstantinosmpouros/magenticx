/**
 * The class names of the one side-panel pattern ("Option A", the Profile /
 * Settings dialog's look; `shared/ui/panel/`). They started as the agent
 * inspector's field chrome and moved here when the panel primitives needed
 * them, so `shared/` never reaches into a feature for them.
 *
 * Import this leaf directly (`@/shared/lib/consts/panel`): the names are short
 * and generic, so they stay out of the `consts` barrel.
 */
import { cn } from "../utils";

/** The app's text input. */
export const INPUT =
  "w-full rounded-xl border border-border/70 bg-background/70 px-3 py-2 text-sm text-foreground shadow-[inset_0_1px_0_hsl(var(--foreground)/0.02)] transition-[border-color,box-shadow] placeholder:text-muted-foreground/80 hover:border-border focus-visible:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 aria-[invalid=true]:border-destructive/60 aria-[invalid=true]:focus-visible:ring-destructive/25";

/** The small button for row and section actions (Add, Edit, Test). */
export const SMALL_BUTTON =
  "inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:min-h-11";

/** A quiet square icon button. */
export const ICON_BUTTON =
  "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:size-11";

/** A multi-line or chip field in the input's look. */
export const FIELD_BOX = cn(
  INPUT,
  "min-h-9 focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/25",
);

/** A panel header's close / back button (an invisible 44px hit area on touch screens). */
export const PANEL_ICON_BUTTON =
  "touch-hit relative flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring";

export const BTN_PRIMARY =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-xl bg-primary px-3.5 text-[13px] font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-ring disabled:pointer-events-none disabled:opacity-50";
export const BTN_SECONDARY =
  "inline-flex h-9 items-center justify-center gap-1.5 rounded-xl border border-border/70 bg-background/70 px-3.5 text-[13px] font-medium text-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring disabled:pointer-events-none disabled:opacity-50";
export const BTN_GHOST =
  "inline-flex h-8 items-center justify-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring";

/** A plain list inside a row (arguments, results): hairlines, no box. */
export const PLAIN_LIST = "divide-y divide-border/40";

/**
 * The light scrim behind the pattern's centre panel and sheets: the canvas
 * stays readable behind the editor (the preview's look, without its blur,
 * which re-filters every pixel behind it on each frame).
 */
export const PANEL_SCRIM = "bg-background/55";

/** A docked panel's width on desktop (px). */
export const PANEL_WIDTH = 420;
