import { useLayoutEffect, useMemo, useRef } from "react";
import {
  observeElementRect,
  useVirtualizer,
  type Rect,
  type Virtualizer,
} from "@tanstack/react-virtual";

import { cellKey, type SheetModel } from "@/features/attachments/lib/workbookModel";

/** The column-letter header's height and the row-number gutter's least width, in px. */
export const SHEET_HEADER_PX = 24;
const GUTTER_MIN_PX = 40;

/**
 * The size assumed for a scroll box that reports none (not laid out yet, or a
 * test DOM without layout), so the first window of cells still renders.
 */
const UNMEASURED_RECT: Rect = { width: 1000, height: 640 };

const observeRectOrFallback = (
  instance: Virtualizer<HTMLDivElement, Element>,
  cb: (rect: Rect) => void,
) =>
  observeElementRect(instance, (rect) =>
    cb(rect.width > 0 && rect.height > 0 ? rect : UNMEASURED_RECT),
  );

/** Prefix sums: `starts[i]` is where item i begins; `starts[n]` is the total. */
function prefixSums(sizes: number[], zoom: number): number[] {
  const starts = new Array<number>(sizes.length + 1);
  starts[0] = 0;
  for (let i = 0; i < sizes.length; i += 1) starts[i + 1] = starts[i] + sizes[i] * zoom;
  return starts;
}

/**
 * The spreadsheet grid's layout: where every row and column starts at the
 * current zoom, the frozen panes' sizes, which rows and columns are near the
 * view (two `@tanstack/react-virtual` virtualizers, one per axis — a 10,000 ×
 * 500 sheet keeps only a screenful of cells in the DOM), and which merged
 * range covers which cell.
 */
export function useSheetGrid(sheet: SheetModel, zoom: number) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const rowStarts = useMemo(() => prefixSums(sheet.rowHeights, zoom), [sheet.rowHeights, zoom]);
  const colStarts = useMemo(() => prefixSums(sheet.colWidths, zoom), [sheet.colWidths, zoom]);
  // Wide enough for the last row number in the header's small type.
  const gutterPx = Math.max(GUTTER_MIN_PX, String(sheet.rowCount).length * 7 + 18);

  const rows = useVirtualizer({
    count: sheet.rowCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => sheet.rowHeights[index] * zoom,
    paddingStart: SHEET_HEADER_PX,
    overscan: 6,
    initialRect: UNMEASURED_RECT,
    observeElementRect: observeRectOrFallback,
  });
  const cols = useVirtualizer({
    horizontal: true,
    count: sheet.colCount,
    getScrollElement: () => scrollRef.current,
    estimateSize: (index) => sheet.colWidths[index] * zoom,
    paddingStart: gutterPx,
    overscan: 3,
    initialRect: UNMEASURED_RECT,
    observeElementRect: observeRectOrFallback,
  });

  // New sizes (zoom, another sheet): the virtualizers re-read every estimate.
  useLayoutEffect(() => {
    rows.measure();
    cols.measure();
  }, [rows, cols, rowStarts, colStarts]);

  // Back to the top-left corner when another sheet opens.
  useLayoutEffect(() => {
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [sheet]);

  /** Merged ranges by the cells they cover (their first cell included). */
  const mergeAt = useMemo(() => {
    const map = new Map<number, number>();
    sheet.merges.forEach((merge, index) => {
      for (let r = merge.top; r <= merge.bottom; r += 1) {
        for (let c = merge.left; c <= merge.right; c += 1) map.set(cellKey(r, c), index);
      }
    });
    return map;
  }, [sheet.merges]);

  const visibleRows = rows.getVirtualItems().map((item) => item.index);
  const visibleCols = cols.getVirtualItems().map((item) => item.index);

  // A zoom keeps the same spot of the sheet at the top-left of the view.
  const zoomRef = useRef(zoom);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const ratio = zoom / zoomRef.current;
    zoomRef.current = zoom;
    if (!el || ratio === 1) return;
    el.scrollTo({ top: el.scrollTop * ratio, left: el.scrollLeft * ratio });
  }, [zoom]);

  return {
    scrollRef,
    rowStarts,
    colStarts,
    gutterPx,
    headerPx: SHEET_HEADER_PX,
    frozenHeight: rowStarts[sheet.frozenRows],
    frozenWidth: colStarts[sheet.frozenCols],
    totalHeight: rowStarts[sheet.rowCount],
    totalWidth: colStarts[sheet.colCount],
    visibleRows,
    visibleCols,
    mergeAt,
  };
}
