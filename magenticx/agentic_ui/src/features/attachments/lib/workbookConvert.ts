/**
 * ExcelJS's workbook → the preview's `WorkbookModel` (runs in the parser
 * worker). Values get their number format applied here with `numfmt`, so
 * dates, percentages and currency read as they do in Excel; colours resolve
 * against the file's theme; formulas are never evaluated — only the result the
 * file saved is shown.
 */
import type { Workbook, Worksheet } from "exceljs";
import { format as formatNumber, formatColor } from "numfmt";

import {
  formatColorHex,
  parseThemePalette,
  resolveFileColor,
  type FileColor,
} from "./workbookColors";
import {
  cellKey,
  columnWidthPx,
  DEFAULT_COL_WIDTH_PX,
  DEFAULT_ROW_HEIGHT_PX,
  MAX_SHEET_CELLS,
  MAX_SHEET_COLS,
  MAX_SHEET_ROWS,
  rowHeightPx,
  safeSheetLink,
  type SheetBorder,
  type SheetCell,
  type SheetCellStyle,
  type SheetMerge,
  type SheetModel,
  type SheetTextRun,
  type SheetValueKind,
  type WorkbookModel,
} from "./workbookModel";

/** Empty grid drawn past the data, so a small sheet still looks like a sheet. */
const MIN_DRAWN_COLS = 26;
const MIN_DRAWN_ROWS = 60;
/** How many empty cells unwrapped text may run across (Excel's is unbounded). */
const MAX_OVERFLOW_COLS = 30;
/** Excel's serial day of 1970-01-01, and the 1904 system's offset from 1900's. */
const UNIX_EPOCH_SERIAL = 25_569;
const DATE1904_OFFSET = 1_462;

/** The loosely typed ExcelJS shapes read here (its d.ts leaves out several). */
type LooseFont = {
  bold?: boolean;
  italic?: boolean;
  underline?: boolean | string;
  strike?: boolean;
  size?: number;
  color?: FileColor;
};
type LooseStyle = {
  numFmt?: string;
  font?: LooseFont;
  fill?: {
    type?: string;
    pattern?: string;
    fgColor?: FileColor;
    bgColor?: FileColor;
    stops?: { color?: FileColor }[];
  };
  alignment?: { horizontal?: string; vertical?: string; wrapText?: boolean; indent?: number };
  border?: Record<string, { style?: string; color?: FileColor } | undefined>;
};
type LooseCell = { type: number; value: unknown; numFmt?: string; style?: LooseStyle; isMerged: boolean; master: { address: string }; address: string; hyperlink?: string };
type RichRun = { text?: string; font?: LooseFont };

/** Value text, kind and runs for one cell value (ExcelJS's union of shapes). */
type Displayed = { text: string; kind: SheetValueKind; runs?: SheetTextRun[]; color?: string };

class WorkbookConverter {
  private readonly palette: string[];
  private readonly date1904: boolean;
  private readonly styles: SheetCellStyle[] = [];
  private readonly styleIndex = new Map<string, number>();

  constructor(private readonly workbook: Workbook) {
    const themes = (workbook as unknown as { _themes?: Record<string, string> })._themes;
    this.palette = parseThemePalette(themes?.theme1);
    this.date1904 = Boolean(
      (workbook.properties as { date1904?: boolean } | undefined)?.date1904,
    );
  }

  convert(): WorkbookModel {
    const sheets = this.workbook.worksheets
      .filter((sheet) => sheet.state !== "hidden" && sheet.state !== "veryHidden")
      .map((sheet) => this.convertSheet(sheet));
    return { sheets, styles: this.styles };
  }

  private color(color: FileColor): string | undefined {
    return resolveFileColor(color, this.palette);
  }

  /** "Automatic" text: no colour, or the theme's text colour / plain black. */
  private fontColor(color: FileColor): string | undefined {
    const hex = this.color(color);
    return hex === "#000000" ? undefined : hex;
  }

  private convertStyle(style: LooseStyle | undefined): number | undefined {
    if (!style) return undefined;
    const out: SheetCellStyle = {};
    const font = style.font;
    if (font) {
      if (font.bold) out.bold = true;
      if (font.italic) out.italic = true;
      if (font.underline && font.underline !== "none") out.underline = true;
      if (font.strike) out.strike = true;
      if (typeof font.size === "number" && font.size > 0 && font.size !== 11) {
        out.size = Math.min(72, Math.max(4, font.size));
      }
      const color = this.fontColor(font.color);
      if (color) out.color = color;
    }
    const fill = this.fillColor(style.fill);
    if (fill) out.fill = fill === "#ffffff" ? "surface" : fill;
    const align = style.alignment;
    if (align) {
      const h = align.horizontal;
      if (h === "left" || h === "right" || h === "justify") out.hAlign = h;
      else if (h === "center" || h === "centerContinuous" || h === "distributed") out.hAlign = "center";
      const v = align.vertical;
      if (v === "top" || v === "middle") out.vAlign = v;
      else if (v === "distributed" || v === "justify") out.vAlign = "middle";
      if (align.wrapText) out.wrap = true;
      if (typeof align.indent === "number" && align.indent > 0) out.indent = Math.min(15, align.indent);
    }
    const borders = this.borders(style.border);
    if (borders) out.borders = borders;

    const key = JSON.stringify(out);
    if (key === "{}") return undefined;
    let index = this.styleIndex.get(key);
    if (index === undefined) {
      index = this.styles.length;
      this.styles.push(out);
      this.styleIndex.set(key, index);
    }
    return index;
  }

  private fillColor(fill: LooseStyle["fill"]): string | undefined {
    if (!fill) return undefined;
    if (fill.type === "pattern") {
      if (!fill.pattern || fill.pattern === "none") return undefined;
      return this.color(fill.fgColor) ?? this.color(fill.bgColor);
    }
    if (fill.type === "gradient") return this.color(fill.stops?.[0]?.color);
    return undefined;
  }

  private borders(border: LooseStyle["border"]): SheetCellStyle["borders"] | undefined {
    if (!border) return undefined;
    const out: NonNullable<SheetCellStyle["borders"]> = {};
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const edge = border[side];
      if (!edge?.style) continue;
      const s = edge.style;
      const width: SheetBorder["width"] = s === "thick" ? 3 : s.startsWith("medium") || s === "double" ? 2 : 1;
      const lineStyle: SheetBorder["style"] =
        s === "double" ? "double" : s === "dotted" || s === "hair" ? "dotted" : /dash/i.test(s) ? "dashed" : "solid";
      out[side] = {
        width: lineStyle === "double" ? 3 : width,
        style: lineStyle,
        ...(this.fontColor(edge.color) ? { color: this.fontColor(edge.color) } : {}),
      };
    }
    return Object.keys(out).length ? out : undefined;
  }

  /** A number (or a date as its serial) through the cell's number format. */
  private formatted(value: number, numFmt: string | undefined): Displayed {
    const pattern = numFmt && numFmt.trim() ? numFmt : "General";
    let text: string;
    let color: string | undefined;
    try {
      text = formatNumber(pattern, value, { throws: false, invalid: String(value), nbsp: false });
      color = formatColorHex(formatColor(pattern, value, { throws: false }));
    } catch {
      text = String(value);
    }
    return { text, kind: "n", color };
  }

  private display(value: unknown, numFmt: string | undefined): Displayed | null {
    if (value == null) return null;
    if (typeof value === "number") return Number.isFinite(value) ? this.formatted(value, numFmt) : null;
    if (typeof value === "string") {
      if (numFmt && /@/.test(numFmt) && numFmt !== "@") {
        try {
          return { text: formatNumber(numFmt, value, { throws: false, invalid: value }), kind: "s" };
        } catch {
          return { text: value, kind: "s" };
        }
      }
      return { text: value, kind: "s" };
    }
    if (typeof value === "boolean") return { text: value ? "TRUE" : "FALSE", kind: "b" };
    if (value instanceof Date) {
      const time = value.getTime();
      if (Number.isNaN(time)) return null;
      const serial = time / 86_400_000 + UNIX_EPOCH_SERIAL - (this.date1904 ? DATE1904_OFFSET : 0);
      return this.formatted(serial, numFmt || "yyyy-mm-dd");
    }
    if (typeof value === "object") {
      const obj = value as Record<string, unknown>;
      if (Array.isArray(obj.richText)) {
        const runs = (obj.richText as RichRun[]).slice(0, 200).map((run) => this.run(run));
        return { text: runs.map((r) => r.text).join(""), kind: "s", runs };
      }
      if ("error" in obj && typeof obj.error === "string") return { text: obj.error, kind: "e" };
      // A formula: only its cached result, never the formula itself evaluated.
      if ("formula" in obj || "sharedFormula" in obj) {
        return "result" in obj ? this.display(obj.result, numFmt) : null;
      }
      if ("text" in obj) return this.display(obj.text, numFmt);
    }
    return null;
  }

  private run(run: RichRun): SheetTextRun {
    const out: SheetTextRun = { text: typeof run.text === "string" ? run.text : "" };
    const font = run.font;
    if (font?.bold) out.bold = true;
    if (font?.italic) out.italic = true;
    if (font?.underline && font.underline !== "none") out.underline = true;
    if (font?.strike) out.strike = true;
    const color = this.fontColor(font?.color);
    if (color) out.color = color;
    return out;
  }

  private convertSheet(sheet: Worksheet): SheetModel {
    const totalRows = sheet.rowCount;
    const totalCols = sheet.columnCount;
    const merges = this.merges(sheet);
    const mergedRight = merges.reduce((max, m) => Math.max(max, m.right + 1), 0);
    const mergedBottom = merges.reduce((max, m) => Math.max(max, m.bottom + 1), 0);
    let dataRows = Math.min(Math.max(totalRows, mergedBottom), MAX_SHEET_ROWS);
    const dataCols = Math.min(Math.max(totalCols, mergedRight), MAX_SHEET_COLS);

    const cells = new Map<number, SheetCell>();
    const rowHeights: number[] = [];
    const defaultRowPx = sheet.properties?.defaultRowHeight
      ? rowHeightPx(sheet.properties.defaultRowHeight)
      : DEFAULT_ROW_HEIGHT_PX;

    for (let r = 0; r < dataRows; r += 1) {
      const row = sheet.findRow(r + 1);
      rowHeights.push(row?.hidden ? 0 : row?.height ? rowHeightPx(row.height) : defaultRowPx);
      if (!row) continue;
      row.eachCell({ includeEmpty: true }, (rawCell, colNumber) => {
        const col = colNumber - 1;
        if (col >= MAX_SHEET_COLS) return;
        const cell = rawCell as unknown as LooseCell;
        // Cells a merge covers draw nothing: the merge's first cell spans them.
        if (cell.isMerged && cell.master.address !== cell.address) return;
        const style = this.convertStyle(cell.style);
        const shown = this.display(cell.value, cell.numFmt ?? cell.style?.numFmt);
        if (!shown && style === undefined) return;
        const out: SheetCell = { text: shown?.text ?? "", kind: shown?.kind ?? "s" };
        if (style !== undefined) out.style = style;
        if (shown?.runs) out.runs = shown.runs;
        if (shown?.color) out.formatColor = shown.color;
        const link = this.link(cell);
        if (link && out.text) out.link = link;
        cells.set(cellKey(r, col), out);
      });
      if (cells.size >= MAX_SHEET_CELLS) {
        dataRows = r + 1;
        break;
      }
    }

    const rowCount = Math.max(dataRows, Math.min(MIN_DRAWN_ROWS, MAX_SHEET_ROWS));
    while (rowHeights.length < rowCount) rowHeights.push(defaultRowPx);
    const colCount = Math.max(dataCols, MIN_DRAWN_COLS);
    const defaultColPx = sheet.properties?.defaultColWidth
      ? columnWidthPx(sheet.properties.defaultColWidth)
      : DEFAULT_COL_WIDTH_PX;
    const colWidths: number[] = [];
    for (let c = 0; c < colCount; c += 1) {
      const column = c < dataCols ? sheet.getColumn(c + 1) : undefined;
      colWidths.push(column?.hidden ? 0 : column?.width ? columnWidthPx(column.width) : defaultColPx);
    }

    const view = sheet.views?.[0] as { state?: string; xSplit?: number; ySplit?: number; showGridLines?: boolean } | undefined;
    const frozen = view?.state === "frozen";
    const keptMerges = merges.filter((m) => m.top < rowCount && m.left < colCount);
    this.markOverflow(cells, keptMerges, colWidths, rowCount, colCount);

    return {
      name: sheet.name,
      rowCount,
      colCount,
      totalRows,
      totalCols,
      colWidths,
      rowHeights,
      frozenRows: frozen ? Math.min(Math.max(0, Math.floor(view?.ySplit ?? 0)), Math.max(0, rowCount - 1)) : 0,
      frozenCols: frozen ? Math.min(Math.max(0, Math.floor(view?.xSplit ?? 0)), Math.max(0, colCount - 1)) : 0,
      showGridLines: view?.showGridLines !== false,
      merges: keptMerges.map((m) => ({
        ...m,
        bottom: Math.min(m.bottom, rowCount - 1),
        right: Math.min(m.right, colCount - 1),
      })),
      cells,
    };
  }

  private link(cell: LooseCell): string | undefined {
    const value = cell.value as { hyperlink?: unknown } | null;
    const raw = value && typeof value === "object" && "hyperlink" in value ? value.hyperlink : cell.hyperlink;
    return safeSheetLink(raw);
  }

  private merges(sheet: Worksheet): SheetMerge[] {
    const ranges = ((sheet as unknown as { model?: { merges?: string[] } }).model?.merges ?? []).slice(0, 20_000);
    const out: SheetMerge[] = [];
    for (const range of ranges) {
      const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(range);
      if (!match) continue;
      const left = columnIndex(match[1]);
      const right = columnIndex(match[3]);
      const top = Number(match[2]) - 1;
      const bottom = Number(match[4]) - 1;
      if (top >= MAX_SHEET_ROWS || left >= MAX_SHEET_COLS) continue;
      out.push({ top, left, bottom, right });
    }
    return out;
  }

  /**
   * Unwrapped, left-aligned text runs on over the empty cells to its right, as
   * in Excel; the grid then draws it across them instead of cutting it off.
   * The text's width is estimated (the worker cannot measure fonts).
   */
  private markOverflow(
    cells: Map<number, SheetCell>,
    merges: SheetMerge[],
    colWidths: number[],
    rowCount: number,
    colCount: number,
  ) {
    const merged = new Set<number>();
    for (const m of merges) {
      for (let r = m.top; r <= Math.min(m.bottom, rowCount - 1); r += 1) {
        for (let c = m.left; c <= Math.min(m.right, colCount - 1); c += 1) merged.add(cellKey(r, c));
      }
      if (merged.size > 2_000_000) break;
    }
    for (const [key, cell] of cells) {
      if (cell.kind !== "s" || !cell.text || merged.has(key)) continue;
      const style = cell.style !== undefined ? this.styles[cell.style] : undefined;
      if (style?.wrap || (style?.hAlign && style.hAlign !== "left")) continue;
      const row = Math.floor(key / 16_384);
      const col = key % 16_384;
      const scale = (style?.size ?? 11) / 11;
      const needed = cell.text.length * 7 * scale + 6 + (style?.indent ?? 0) * 9;
      let width = colWidths[col] ?? 0;
      let span = 0;
      while (width < needed && span < MAX_OVERFLOW_COLS && col + span + 1 < colCount) {
        const nextKey = cellKey(row, col + span + 1);
        const next = cells.get(nextKey);
        if ((next && (next.text || next.style !== undefined)) || merged.has(nextKey)) break;
        span += 1;
        width += colWidths[col + span] ?? 0;
      }
      if (span > 0) cell.overflow = span;
    }
  }
}

function columnIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** The preview's model of a loaded ExcelJS workbook. */
export function convertWorkbook(workbook: Workbook): WorkbookModel {
  return new WorkbookConverter(workbook).convert();
}
