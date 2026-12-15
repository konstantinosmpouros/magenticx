import * as React from "react";
import { useTranslation } from "react-i18next";

import { useSheetGrid } from "@/features/attachments/hooks/useSheetGrid";
import { useSurfaceRgb } from "@/features/attachments/hooks/useSurfaceRgb";
import { cellBorderCss, cellCss, cellTextColor } from "@/features/attachments/lib/sheetCellCss";
import {
  cellKey,
  columnName,
  safeSheetLink,
  type SheetCell,
  type SheetCellStyle,
  type SheetModel,
} from "@/features/attachments/lib/workbookModel";
import { cn } from "@/shared/lib/utils";

/*
 * Built here rather than taken from a data-grid library: the ready-made grids
 * (AG Grid, Glide, TanStack Table) are editors with their own chrome, cell
 * model and CSS, and none draws Excel's own look — merged ranges, overflowing
 * text, the file's fills and borders, frozen panes. This is a read-only view
 * over `@tanstack/react-virtual`, which does the windowing.
 *
 * Layout: one scroll box holding a top band (column letters + frozen rows,
 * `sticky top`) and a body band, each split into a left part (row numbers +
 * frozen columns, `sticky left`) and the scrolling rest. Native sticky keeps
 * the headers locked to the scroll on touch momentum too, which a scroll
 * listener moving them would not.
 */

type Rgb = [number, number, number];
type Grid = ReturnType<typeof useSheetGrid>;

type PaneProps = {
  sheet: SheetModel;
  styles: SheetCellStyle[];
  grid: Grid;
  rows: number[];
  cols: number[];
  /** The pane's first row and column: positions are measured from them. */
  originRow: number;
  originCol: number;
  /** The pane's row and column regions (frozen or not), as [first, end). */
  rowRegion: [number, number];
  colRegion: [number, number];
  /** Where the pane's cells start inside its part (after the gutter / header). */
  offsetX: number;
  offsetY: number;
  zoom: number;
  surface: Rgb | null;
};

/** How far back a cell's overflowing text may come from (as the parser caps it). */
const OVERFLOW_LOOKBACK = 30;

function CellContent({ cell, style, surface }: { cell: SheetCell; style?: SheetCellStyle; surface: Rgb | null }) {
  const content = cell.runs
    ? cell.runs.map((run, index) => (
        // Runs never reorder; the index is their identity.
        <span
          key={index}
          style={{
            fontWeight: run.bold ? 700 : undefined,
            fontStyle: run.italic ? "italic" : undefined,
            textDecorationLine:
              [run.underline ? "underline" : "", run.strike ? "line-through" : ""].filter(Boolean).join(" ") ||
              undefined,
            color: run.color ? cellTextColor(cell, style, surface, run.color) : undefined,
          }}
        >
          {run.text}
        </span>
      ))
    : cell.text;
  // Checked again here, not only by the parser: only http(s) / mailto open.
  const href = cell.link ? safeSheetLink(cell.link) : undefined;
  if (!href) return <>{content}</>;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={cn("underline underline-offset-2", !style?.color && "text-primary")}
    >
      {content}
    </a>
  );
}

const CellBox = React.memo(function CellBox({
  cell,
  style,
  left,
  top,
  width,
  height,
  zoom,
  surface,
}: {
  cell: SheetCell;
  style?: SheetCellStyle;
  left: number;
  top: number;
  width: number;
  height: number;
  zoom: number;
  surface: Rgb | null;
}) {
  const css = cellCss(cell, style, zoom, surface);
  const borders = cellBorderCss(style, zoom, surface);
  const filled = Boolean(css.backgroundColor);
  // Text running over its neighbours hides their gridlines (on the surface
  // colour), but keeps the line along its own right and bottom edges.
  const covers = !filled && (Boolean(cell.overflow) || style?.fill === "surface");
  return (
    <div
      className={cn("absolute flex overflow-hidden", covers && "bg-background")}
      style={{
        ...css,
        left,
        top,
        width: covers ? width - 1 : width,
        height: covers ? height - 1 : height,
      }}
    >
      <span className={style?.wrap ? "min-w-0 flex-1 whitespace-pre-wrap break-words" : "whitespace-pre"}>
        <CellContent cell={cell} style={style} surface={surface} />
      </span>
      {borders ? (
        <span aria-hidden className="pointer-events-none absolute -left-px -top-px bottom-0 right-0" style={borders} />
      ) : null}
    </div>
  );
});

/** One quadrant's cells, merged ranges and gridlines. */
function Pane({
  sheet,
  styles,
  grid,
  rows,
  cols,
  originRow,
  originCol,
  rowRegion,
  colRegion,
  offsetX,
  offsetY,
  zoom,
  surface,
}: PaneProps) {
  if (rows.length === 0 || cols.length === 0) return null;
  const { rowStarts, colStarts, mergeAt } = grid;
  const x = (c: number) => offsetX + colStarts[c] - colStarts[originCol];
  const y = (r: number) => offsetY + rowStarts[r] - rowStarts[originRow];
  const firstRow = rows[0];
  const lastRow = rows[rows.length - 1];
  const firstCol = cols[0];
  const lastCol = cols[cols.length - 1];

  const boxes: React.ReactNode[] = [];
  const pushCell = (r: number, c: number, cell: SheetCell, endCol: number, endRow: number) => {
    const style = cell.style !== undefined ? styles[cell.style] : undefined;
    boxes.push(
      <CellBox
        key={`${r}:${c}`}
        cell={cell}
        style={style}
        left={x(c)}
        top={y(r)}
        width={colStarts[endCol + 1] - colStarts[c]}
        height={rowStarts[endRow + 1] - rowStarts[r]}
        zoom={zoom}
        surface={surface}
      />,
    );
  };

  for (const r of rows) {
    if (sheet.rowHeights[r] === 0) continue;
    // Text overflowing into the view from a cell left of it.
    for (let c = firstCol - 1; c >= Math.max(colRegion[0], firstCol - OVERFLOW_LOOKBACK); c -= 1) {
      const cell = sheet.cells.get(cellKey(r, c));
      if (!cell) continue;
      if (cell.overflow && c + cell.overflow >= firstCol) pushCell(r, c, cell, c + cell.overflow, r);
      break;
    }
    for (const c of cols) {
      const key = cellKey(r, c);
      if (mergeAt.has(key)) continue;
      const cell = sheet.cells.get(key);
      if (cell) pushCell(r, c, cell, c + (cell.overflow ?? 0), r);
    }
  }

  // Merged ranges anchored in this pane that reach into the view.
  sheet.merges.forEach((merge) => {
    if (merge.top < rowRegion[0] || merge.top >= rowRegion[1]) return;
    if (merge.left < colRegion[0] || merge.left >= colRegion[1]) return;
    if (merge.bottom < firstRow || merge.top > lastRow || merge.right < firstCol || merge.left > lastCol) return;
    const cell = sheet.cells.get(cellKey(merge.top, merge.left)) ?? { text: "", kind: "s" as const };
    if (!cell.text && cell.style === undefined) return;
    pushCell(merge.top, merge.left, cell, merge.right, merge.bottom);
  });

  const lineTop = y(firstRow);
  const lineHeight = y(lastRow) + rowStarts[lastRow + 1] - rowStarts[lastRow] - lineTop;
  const lineLeft = x(firstCol);
  const lineWidth = x(lastCol) + colStarts[lastCol + 1] - colStarts[lastCol] - lineLeft;

  return (
    <>
      {sheet.showGridLines ? (
        <>
          {cols.map((c) =>
            sheet.colWidths[c] === 0 ? null : (
              <div
                key={`v${c}`}
                aria-hidden
                className="absolute w-px bg-border"
                style={{ left: x(c + 1) - 1, top: lineTop, height: lineHeight }}
              />
            ),
          )}
          {rows.map((r) =>
            sheet.rowHeights[r] === 0 ? null : (
              <div
                key={`h${r}`}
                aria-hidden
                className="absolute h-px bg-border"
                style={{ top: y(r + 1) - 1, left: lineLeft, width: lineWidth }}
              />
            ),
          )}
        </>
      ) : null}
      {boxes}
    </>
  );
}

const HEADER_CELL =
  "absolute flex items-center justify-center overflow-hidden border-b border-r border-border bg-muted text-[11px] font-medium tabular-nums text-muted-foreground";

function ColumnHeaders({ cols, grid, originCol, offsetX }: { cols: number[]; grid: Grid; originCol: number; offsetX: number }) {
  return (
    <>
      {cols.map((c) => {
        const width = grid.colStarts[c + 1] - grid.colStarts[c];
        if (width === 0) return null;
        return (
          <div
            key={c}
            className={HEADER_CELL}
            style={{ left: offsetX + grid.colStarts[c] - grid.colStarts[originCol], top: 0, width, height: grid.headerPx }}
          >
            {columnName(c)}
          </div>
        );
      })}
    </>
  );
}

function RowNumbers({ rows, grid, originRow, offsetY }: { rows: number[]; grid: Grid; originRow: number; offsetY: number }) {
  return (
    <>
      {rows.map((r) => {
        const height = grid.rowStarts[r + 1] - grid.rowStarts[r];
        if (height === 0) return null;
        return (
          <div
            key={r}
            className={HEADER_CELL}
            style={{ top: offsetY + grid.rowStarts[r] - grid.rowStarts[originRow], left: 0, width: grid.gutterPx, height }}
          >
            {r + 1}
          </div>
        );
      })}
    </>
  );
}

type SheetGridProps = {
  sheet: SheetModel;
  styles: SheetCellStyle[];
  zoom: number;
  /** Shown under the last row when the caps left part of the sheet out. */
  note?: string;
};

/**
 * One sheet as Excel draws it: column letters and row numbers on the theme's
 * muted chrome, the cells on the sheet surface, the file's widths, heights,
 * fonts, fills, borders, merges and frozen panes, and only the cells near the
 * view in the DOM.
 */
export function SheetGrid({ sheet, styles, zoom, note }: SheetGridProps) {
  const { t } = useTranslation("attachments");
  const grid = useSheetGrid(sheet, zoom);
  const surface = useSurfaceRgb(grid.scrollRef);
  const fr = sheet.frozenRows;
  const fc = sheet.frozenCols;
  const frozenRowList = React.useMemo(() => Array.from({ length: fr }, (_, i) => i), [fr]);
  const frozenColList = React.useMemo(() => Array.from({ length: fc }, (_, i) => i), [fc]);
  const bodyRows = grid.visibleRows.filter((r) => r >= fr);
  const bodyCols = grid.visibleCols.filter((c) => c >= fc);

  const leftWidth = grid.gutterPx + grid.frozenWidth;
  const rightWidth = grid.totalWidth - grid.frozenWidth;
  const topHeight = grid.headerPx + grid.frozenHeight;
  const bodyHeight = grid.totalHeight - grid.frozenHeight;
  const paneCommon = { sheet, styles, grid, zoom, surface };
  const rowsFrozen: [number, number] = [0, fr];
  const rowsBody: [number, number] = [fr, sheet.rowCount];
  const colsFrozen: [number, number] = [0, fc];
  const colsBody: [number, number] = [fc, sheet.colCount];

  return (
    <div
      ref={grid.scrollRef}
      role="region"
      aria-label={t("preview.sheet", { name: sheet.name })}
      tabIndex={0}
      className="h-full overflow-auto overscroll-contain bg-background text-foreground [-webkit-overflow-scrolling:touch] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
    >
      <div className="relative" style={{ width: leftWidth + rightWidth, minHeight: topHeight + bodyHeight }}>
        {/* Top band: column letters and the frozen rows. */}
        <div className="sticky top-0 z-30 flex" style={{ height: topHeight, width: leftWidth + rightWidth }}>
          <div className="sticky left-0 z-10 shrink-0 overflow-hidden bg-background" style={{ width: leftWidth, height: topHeight }}>
            <div className={cn(HEADER_CELL, "left-0 top-0")} style={{ width: grid.gutterPx, height: grid.headerPx }} aria-hidden />
            <ColumnHeaders cols={frozenColList} grid={grid} originCol={0} offsetX={grid.gutterPx} />
            <div className="absolute bottom-0 left-0 bg-muted" style={{ top: grid.headerPx, width: grid.gutterPx }} aria-hidden />
            <RowNumbers rows={frozenRowList} grid={grid} originRow={0} offsetY={grid.headerPx} />
            <Pane {...paneCommon} rows={frozenRowList} cols={frozenColList} originRow={0} originCol={0} rowRegion={rowsFrozen} colRegion={colsFrozen} offsetX={grid.gutterPx} offsetY={grid.headerPx} />
            {fc > 0 ? <div aria-hidden className="absolute bottom-0 right-0 top-0 w-px bg-muted-foreground/50" /> : null}
            {fr > 0 ? <div aria-hidden className="absolute bottom-0 left-0 right-0 h-px bg-muted-foreground/50" /> : null}
          </div>
          <div className="relative shrink-0 overflow-hidden bg-background" style={{ width: rightWidth, height: topHeight }}>
            <div className="absolute inset-x-0 top-0 border-b border-border bg-muted" style={{ height: grid.headerPx }} aria-hidden />
            <ColumnHeaders cols={bodyCols} grid={grid} originCol={fc} offsetX={0} />
            <Pane {...paneCommon} rows={frozenRowList} cols={bodyCols} originRow={0} originCol={fc} rowRegion={rowsFrozen} colRegion={colsBody} offsetX={0} offsetY={grid.headerPx} />
            {fr > 0 ? <div aria-hidden className="absolute bottom-0 left-0 right-0 h-px bg-muted-foreground/50" /> : null}
          </div>
        </div>

        {/* Body band: row numbers and frozen columns, then the rest. */}
        <div className="flex" style={{ height: bodyHeight, width: leftWidth + rightWidth }}>
          <div className="sticky left-0 z-20 shrink-0 overflow-hidden bg-background" style={{ width: leftWidth, height: bodyHeight }}>
            <div className="absolute inset-y-0 left-0 border-r border-border bg-muted" style={{ width: grid.gutterPx }} aria-hidden />
            <RowNumbers rows={bodyRows} grid={grid} originRow={fr} offsetY={0} />
            <Pane {...paneCommon} rows={bodyRows} cols={frozenColList} originRow={fr} originCol={0} rowRegion={rowsBody} colRegion={colsFrozen} offsetX={grid.gutterPx} offsetY={0} />
            {fc > 0 ? <div aria-hidden className="absolute bottom-0 right-0 top-0 w-px bg-muted-foreground/50" /> : null}
          </div>
          <div className="relative shrink-0 overflow-hidden" style={{ width: rightWidth, height: bodyHeight }}>
            <Pane {...paneCommon} rows={bodyRows} cols={bodyCols} originRow={fr} originCol={fc} rowRegion={rowsBody} colRegion={colsBody} offsetX={0} offsetY={0} />
          </div>
        </div>

        {note ? (
          <p className="sticky left-0 w-max max-w-[100vw] px-4 py-3 text-xs text-muted-foreground">{note}</p>
        ) : null}
      </div>
    </div>
  );
}
