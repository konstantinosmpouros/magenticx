/** Class strings shared by the file preview's parts (header, PDF toolbar). */

/**
 * Hover and focus for the header's and the PDF toolbar's ghost buttons. The
 * `after:` layer widens the 36 px button to a 44 px touch target without
 * making it look any bigger.
 */
export const PREVIEW_GHOST_BUTTON =
  "relative inline-flex items-center justify-center text-foreground transition-colors after:absolute after:-inset-1 after:content-[''] hover:bg-[hsl(var(--hover-surface))] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";
