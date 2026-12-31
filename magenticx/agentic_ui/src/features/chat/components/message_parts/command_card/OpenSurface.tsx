/**
 * A command card clicked whole (Deep research's report, its stopped card with
 * a kept draft): the card is one button laid under its content, and its
 * other actions (Details, Download) are sibling buttons over it — never a button inside
 * a button. The content lets clicks through (`pointer-events-none`), the
 * other actions take them back (`pointer-events-auto`), so a click anywhere
 * else on the card is the open button's: one tab stop for the card, one per
 * other action, Enter or Space on the card opens it.
 *
 * The open button carries the card's hover and pressed wash (a light one: the
 * card is large, and its preview has a wash of its own) and its focus
 * ring (inset: the card clips what lies outside it). `OpenCue` is the "Open"
 * the card still shows: what a click does, drawn as a button but not one (the
 * card is the button, with the accessible name).
 *
 * Written here because the pattern (a stretched primary action with sibling
 * actions over it) has no ready-made component; the cue copies the shared
 * `Button`'s primary and secondary looks.
 */
import type { ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

/** The open button: the whole card, under its content. */
export const OPEN_SURFACE =
  "absolute inset-0 cursor-pointer rounded-[inherit] transition-colors duration-150 hover:bg-[hsl(var(--hover-surface)/0.4)] active:bg-[hsl(var(--hover-surface)/0.8)] focus-ring focus-visible:ring-inset";

/** The "Open" the card shows: a button's look, not a button (the card is). */
export function OpenCue({
  secondary = false,
  children,
}: {
  /** The softer look (a stopped research's Open draft) instead of the primary one (Open report). */
  secondary?: boolean;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap rounded-full px-3.5 text-[13px]",
        secondary
          ? "bg-secondary font-medium text-secondary-foreground"
          : "bg-primary font-semibold text-primary-foreground",
      )}
    >
      {children}
    </span>
  );
}
