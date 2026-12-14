import { CANVAS_MIN_WIDTH } from "@/features/workflows/lib/consts";

/**
 * Whether a docked side panel of `panelWidth` fits beside the canvas in a
 * view `viewWidth` wide (the view's own width, not the window's: the app
 * sidebar takes its share), and how wide it may be so the canvas keeps
 * `CANVAS_MIN_WIDTH`. Not measured yet (0): it fits, as before.
 */
export function sidePanelRoom(
  viewWidth: number,
  panelWidth: number,
  panelMin = panelWidth,
): { fits: boolean; width: number } {
  if (viewWidth <= 0) return { fits: true, width: panelWidth };
  const room = viewWidth - CANVAS_MIN_WIDTH;
  if (room < panelMin) return { fits: false, width: panelWidth };
  return { fits: true, width: Math.min(panelWidth, room) };
}
