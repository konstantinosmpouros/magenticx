/**
 * The Share card's constants.
 *
 * The card is charcoal in every theme (its own neutral palette, not the app's
 * tokens), so its date picker gets that palette as a picker surface: the
 * popover one step above the card, the card's grey border and labels, white
 * text, and the picked day filled white with dark text like the card's
 * "Create link" pill. Each value is the card's own colour read as opaque HSL
 * channels (the card's translucent whites flattened onto its charcoal).
 */
import type { PickerSurface } from "@/shared/lib/types";

export const SHARE_PICKER_SURFACE: PickerSurface = {
  // The card is 8% (#151515); the popover sits one step above, like its inner panels.
  bg: "0 0% 11%",
  fg: "0 0% 100%",
  // The card's white/48 labels.
  muted: "0 0% 56%",
  // The card's white/14 borders.
  border: "0 0% 22%",
  // The white "Create link" pill and its black text.
  accent: "0 0% 100%",
  accentFg: "0 0% 4%",
  // The card's white/8 hover, and one step more for the keyboard-active cell.
  hover: "0 0% 17%",
  hoverStrong: "0 0% 21%",
  // Its white focus ring.
  ring: "0 0% 100%",
};
