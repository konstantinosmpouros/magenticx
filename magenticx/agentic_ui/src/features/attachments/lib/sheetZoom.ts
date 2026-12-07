/** The spreadsheet preview's zoom stops; 1 is the file's own sizes. */
export const SHEET_ZOOM_STEPS = [0.5, 0.75, 0.9, 1, 1.25, 1.5, 2] as const;

/** The next zoom stop up (`direction` 1) or down (-1) from `zoom`. */
export function stepSheetZoom(zoom: number, direction: 1 | -1): number {
  if (direction > 0) return SHEET_ZOOM_STEPS.find((step) => step > zoom + 1e-6) ?? zoom;
  return [...SHEET_ZOOM_STEPS].reverse().find((step) => step < zoom - 1e-6) ?? zoom;
}
