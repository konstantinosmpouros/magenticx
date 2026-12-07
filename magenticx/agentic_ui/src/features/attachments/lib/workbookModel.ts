/**
 * The spreadsheet preview's data: a workbook reduced to what the grid draws.
 *
 * The parser (ExcelJS, in a worker) hands this plain, structured-cloneable
 * shape back to the page; nothing of the file's own objects crosses over, and
 * no formula is ever evaluated — a formula cell shows the result the file
 * saved with it, or nothing.
 */

/** The rows of a sheet the preview draws; the rest is a download away. */
export const MAX_SHEET_ROWS = 10_000;
/** The columns of a sheet the preview draws (Excel allows 16,384). */
export const MAX_SHEET_COLS = 500;
/** Cells kept per sheet; a sheet past it is cut at the row where it ran out. */
export const MAX_SHEET_CELLS = 1_000_000;

/** A border edge: its width in CSS px (at 100%), line style and colour. */
export type SheetBorder = {
  width: 1 | 2 | 3;
  style: "solid" | "dashed" | "dotted" | "double";
  /** `#rrggbb`; absent = the file's "automatic" colour (the text colour). */
  color?: string;
};

/**
 * A cell's look. Colours are `#rrggbb` resolved from the file's theme; an
 * absent `color` is Excel's "automatic" text colour, and `fill: "surface"` is
 * a white fill, which is just the sheet's own surface (it hides gridlines).
 */
export type SheetCellStyle = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  /** Font size in points. */
  size?: number;
  color?: string;
  fill?: string;
  hAlign?: "left" | "center" | "right" | "justify";
  vAlign?: "top" | "middle" | "bottom";
  wrap?: boolean;
  /** Indent level (Excel indents ~9 px per level). */
  indent?: number;
  borders?: { top?: SheetBorder; right?: SheetBorder; bottom?: SheetBorder; left?: SheetBorder };
};

/** One run of a rich-text cell. */
export type SheetTextRun = {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  color?: string;
};

/** n = number or date (right-aligned), s = text, b = boolean, e = error. */
export type SheetValueKind = "n" | "s" | "b" | "e";

export type SheetCell = {
  /** The displayed text: the value with its number format applied. */
  text: string;
  kind: SheetValueKind;
  /** Index into the workbook's `styles`. */
  style?: number;
  /** A colour the number format picked (`[Red]` on negatives). */
  formatColor?: string;
  runs?: SheetTextRun[];
  /** An http(s) or mailto link; every other scheme is dropped by the parser. */
  link?: string;
  /** Unwrapped text running over this many empty cells to its right. */
  overflow?: number;
};

/** A merged range, 0-based and inclusive. */
export type SheetMerge = { top: number; left: number; bottom: number; right: number };

export type SheetModel = {
  name: string;
  /** Rows and columns drawn (data, then a little empty grid, within the caps). */
  rowCount: number;
  colCount: number;
  /** The sheet's real size, to say what the caps left out. */
  totalRows: number;
  totalCols: number;
  /** Sizes in CSS px at 100%; 0 for a hidden row or column. */
  colWidths: number[];
  rowHeights: number[];
  frozenRows: number;
  frozenCols: number;
  showGridLines: boolean;
  merges: SheetMerge[];
  /** Keyed by `cellKey(row, col)`, 0-based. Empty, unstyled cells are left out. */
  cells: Map<number, SheetCell>;
};

export type WorkbookModel = {
  sheets: SheetModel[];
  styles: SheetCellStyle[];
};

/** One number per cell position: rows and columns are both below 2^14·2^20. */
export function cellKey(row: number, col: number): number {
  return row * 16_384 + col;
}

/** Excel's default column (8.43 characters) and row (15 pt) in CSS px. */
export const DEFAULT_COL_WIDTH_PX = 64;
export const DEFAULT_ROW_HEIGHT_PX = 20;

/** A column width in Excel's "characters of the default font" to CSS px. */
export function columnWidthPx(chars: number): number {
  return Math.max(0, Math.round(chars * 7 + 5));
}

/** A row height in points to CSS px. */
export function rowHeightPx(points: number): number {
  return Math.max(0, Math.round((points * 4) / 3));
}

/** "A", "B", … "Z", "AA", … for a 0-based column. */
export function columnName(col: number): string {
  let name = "";
  let n = col + 1;
  while (n > 0) {
    const rem = (n - 1) % 26;
    name = String.fromCharCode(65 + rem) + name;
    n = Math.floor((n - 1) / 26);
  }
  return name;
}

/**
 * A link the preview may open: http(s) and mailto only, parsed (so the scheme
 * is the real one, not a look-alike); anything else — javascript:, data:,
 * file:, in-workbook "#Sheet!A1" jumps — is no link at all.
 */
export function safeSheetLink(raw: unknown): string | undefined {
  if (typeof raw !== "string" || raw.length > 2048) return undefined;
  try {
    const url = new URL(raw.trim());
    return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:"
      ? url.href
      : undefined;
  } catch {
    return undefined;
  }
}
