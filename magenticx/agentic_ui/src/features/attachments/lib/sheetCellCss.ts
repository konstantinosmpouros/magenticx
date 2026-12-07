/**
 * One spreadsheet cell's inline look (CSS) from its model: the file's fonts,
 * fills, alignment and borders, at the grid's zoom, with colours kept
 * readable on the theme's sheet surface. Only the file's own colours are
 * inline; the surface, gridlines and "automatic" text use the theme's tokens.
 */
import type { CSSProperties } from "react";

import { autoTextOn, fillOnSurface, hexToRgb, readableOnSurface } from "./workbookColors";
import type { SheetBorder, SheetCell, SheetCellStyle } from "./workbookModel";

/** Excel's 11 pt Calibri is narrow; the app's sans at 90% keeps text inside its columns. */
const FONT_SCALE = 0.9;
const INDENT_PX = 9;
const PAD_X_PX = 4;

type Rgb = [number, number, number];

/** The fill a cell is drawn with on this surface (see `fillOnSurface`), if any. */
export function cellFill(style: SheetCellStyle | undefined, surface: Rgb | null) {
  return style?.fill && style.fill !== "surface" ? fillOnSurface(style.fill, surface) : undefined;
}

/** The text colour a cell is drawn in, or undefined for the theme's own. */
export function cellTextColor(
  cell: Pick<SheetCell, "formatColor">,
  style: SheetCellStyle | undefined,
  surface: Rgb | null,
  runColor?: string,
): string | undefined {
  const authored = runColor ?? cell.formatColor ?? style?.color;
  const fill = cellFill(style, surface);
  if (fill && !fill.sunk) return authored ?? autoTextOn(fill.hex);
  // On a sunk fill the text is read against that fill, like on the surface.
  if (fill) return authored ? readableOnSurface(authored, hexToRgb(fill.hex)) : undefined;
  return authored ? readableOnSurface(authored, surface) : undefined;
}

function borderCss(edge: SheetBorder | undefined, surface: Rgb | null, zoom: number): string | undefined {
  if (!edge) return undefined;
  const width = Math.max(1, Math.round(edge.width * Math.min(zoom, 1.5)));
  const color = edge.color ? readableOnSurface(edge.color, surface, 3) : "hsl(var(--foreground))";
  return `${width}px ${edge.style} ${color}`;
}

/** The cell box's inline style (position and size come from the grid). */
export function cellCss(
  cell: SheetCell,
  style: SheetCellStyle | undefined,
  zoom: number,
  surface: Rgb | null,
): CSSProperties {
  const hAlign =
    style?.hAlign ?? (cell.kind === "n" ? "right" : cell.kind === "b" || cell.kind === "e" ? "center" : "left");
  const vAlign = style?.vAlign ?? "bottom";
  const fontPx = (style?.size ?? 11) * (4 / 3) * FONT_SCALE * zoom;
  const indent = (style?.indent ?? 0) * INDENT_PX * zoom;
  const fill = cellFill(style, surface)?.hex;
  return {
    fontSize: `${fontPx}px`,
    lineHeight: 1.25,
    fontWeight: style?.bold ? 700 : undefined,
    fontStyle: style?.italic ? "italic" : undefined,
    textDecorationLine:
      [style?.underline ? "underline" : "", style?.strike ? "line-through" : ""].filter(Boolean).join(" ") ||
      undefined,
    color: cellTextColor(cell, style, surface),
    backgroundColor: fill,
    justifyContent: hAlign === "right" ? "flex-end" : hAlign === "center" ? "center" : "flex-start",
    textAlign: hAlign === "justify" ? "justify" : hAlign,
    alignItems: vAlign === "top" ? "flex-start" : vAlign === "middle" ? "center" : "flex-end",
    paddingLeft: `${PAD_X_PX * zoom + (hAlign === "left" ? indent : 0)}px`,
    paddingRight: `${PAD_X_PX * zoom + (hAlign === "right" ? indent : 0)}px`,
    paddingBlock: `${Math.max(1, zoom)}px`,
  };
}

/** The file's borders, drawn one pixel up and left so they sit on the gridlines. */
export function cellBorderCss(
  style: SheetCellStyle | undefined,
  zoom: number,
  surface: Rgb | null,
): CSSProperties | null {
  const borders = style?.borders;
  if (!borders) return null;
  return {
    borderTop: borderCss(borders.top, surface, zoom),
    borderRight: borderCss(borders.right, surface, zoom),
    borderBottom: borderCss(borders.bottom, surface, zoom),
    borderLeft: borderCss(borders.left, surface, zoom),
  };
}
