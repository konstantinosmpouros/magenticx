/**
 * The look of the floating pill at the foot of what stands beside the chat, and
 * of Ask agent in it: a document's toolbar (`CanvasToolbar`) and a live page's
 * ask bar (`LivePageAskBar`). Class names only, so a page does not load the
 * editor for them.
 */

/** The pill itself. */
export const ASK_PILL =
  "pointer-events-auto flex max-w-full items-center gap-0.5 rounded-2xl border border-border/70 bg-popover/95 p-1 text-popover-foreground shadow-lg shadow-foreground/5 backdrop-blur-md";

const ASK_BUTTON =
  "flex shrink-0 items-center justify-center gap-1.5 rounded-full bg-foreground text-[13px] font-medium text-background shadow-sm transition-[background-color,opacity] duration-150 motion-reduce:transition-none [touch-action:manipulation] hover:bg-foreground/85 focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-disabled:bg-muted aria-disabled:text-muted-foreground aria-disabled:shadow-none aria-disabled:hover:bg-muted data-[state=open]:bg-foreground/85 h-9 [@media(pointer:coarse)]:h-11 [@media(pointer:fine)]:h-8";

/** Ask agent: the orb and its name, or the orb alone where there is little room. */
export const askButton = (compact: boolean): string =>
  `${ASK_BUTTON} ${
    compact
      ? "w-9 [@media(pointer:coarse)]:w-11 [@media(pointer:fine)]:w-8"
      : "pl-1.5 pr-3 [@media(pointer:coarse)]:pl-2 [@media(pointer:coarse)]:pr-3.5"
  }`;

/** The one line to write in. */
export const ASK_INPUT =
  "h-9 min-w-0 flex-1 rounded-full border border-input bg-background px-3.5 text-base text-foreground placeholder:text-muted-foreground focus-ring sm:text-sm [@media(pointer:coarse)]:h-11";

/** The round send button beside it. */
export const ASK_SEND =
  "flex size-9 shrink-0 items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity duration-150 hover:bg-primary/90 focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background aria-disabled:opacity-40 [@media(pointer:coarse)]:size-11";
