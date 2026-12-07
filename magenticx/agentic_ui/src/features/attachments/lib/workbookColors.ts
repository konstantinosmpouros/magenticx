/**
 * Colours for the spreadsheet preview: the file's own (theme slots with
 * tints, legacy indexed colours, ARGB) resolved to `#rrggbb`, and the small
 * contrast helpers that keep them readable on the theme's sheet surface.
 *
 * The hex values here are the file format's data (Excel's default palette),
 * not the app's chrome, which only ever uses the theme's tokens.
 */

/** Office's default theme, in Excel's slot order (lt1, dk1, lt2, dk2, accent1–6, hlink, folHlink). */
const DEFAULT_THEME = [
  "FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31",
  "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72",
];

/** Excel's legacy indexed palette (0–63); 64 is the system foreground ("automatic"). */
const INDEXED = [
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "000000", "FFFFFF", "FF0000", "00FF00", "0000FF", "FFFF00", "FF00FF", "00FFFF",
  "800000", "008000", "000080", "808000", "800080", "008080", "C0C0C0", "808080",
  "9999FF", "993366", "FFFFCC", "CCFFFF", "660066", "FF8080", "0066CC", "CCCCFF",
  "000080", "FF00FF", "FFFF00", "00FFFF", "800080", "800000", "008080", "0000FF",
  "00CCFF", "CCFFFF", "CCFFCC", "FFFF99", "99CCFF", "FF99CC", "CC99FF", "FFCC99",
  "3366FF", "33CCCC", "99CC00", "FFCC00", "FF9900", "FF6600", "666699", "969696",
  "003366", "339966", "003300", "333300", "993300", "993366", "333399", "333333",
];

/** The colour names a number format may use (`[Red]`), as Excel draws them. */
const FORMAT_COLORS: Record<string, string> = {
  black: "#000000",
  blue: "#0000ff",
  cyan: "#00ffff",
  green: "#00ff00",
  magenta: "#ff00ff",
  red: "#ff0000",
  white: "#ffffff",
  yellow: "#ffff00",
};

const SLOT_ORDER = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"];

/**
 * The workbook theme's twelve colours, read from its theme XML with a plain
 * pattern (the parser runs in a worker, which has no DOMParser). A slot the
 * XML does not give keeps Office's default.
 */
export function parseThemePalette(themeXml: string | undefined): string[] {
  const palette = [...DEFAULT_THEME];
  if (!themeXml) return palette;
  SLOT_ORDER.forEach((slot, index) => {
    const match = new RegExp(
      `<a:${slot}>\\s*<a:(?:srgbClr\\s+val|sysClr\\s[^>]*?lastClr)="([0-9A-Fa-f]{6})"`,
    ).exec(themeXml);
    if (match) palette[index] = match[1].toUpperCase();
  });
  return palette;
}

type Rgb = [number, number, number];

export function hexToRgb(hex: string): Rgb {
  const clean = hex.replace("#", "");
  return [0, 2, 4].map((i) => parseInt(clean.slice(i, i + 2), 16)) as Rgb;
}

export function rgbToHex([r, g, b]: Rgb): string {
  return `#${[r, g, b].map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("")}`;
}

/** Excel's tint: towards white (positive) or black (negative) in HSL lightness. */
function applyTint(hex: string, tint: number): string {
  const [r, g, b] = hexToRgb(hex).map((v) => v / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  let l = (max + min) / 2;
  const d = max - min;
  let h = 0;
  let s = 0;
  if (d !== 0) {
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
    else if (max === g) h = ((b - r) / d + 2) / 6;
    else h = ((r - g) / d + 4) / 6;
  }
  l = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  const hue = (p: number, q: number, t: number) => {
    let tt = t;
    if (tt < 0) tt += 1;
    if (tt > 1) tt -= 1;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  if (s === 0) return rgbToHex([l * 255, l * 255, l * 255]);
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  return rgbToHex([hue(p, q, h + 1 / 3) * 255, hue(p, q, h) * 255, hue(p, q, h - 1 / 3) * 255]);
}

/** A colour as ExcelJS hands it over: `{ argb }`, `{ theme, tint }` or `{ indexed }`. */
export type FileColor = { argb?: string; theme?: number; tint?: number; indexed?: number } | undefined;

/** A file colour as `#rrggbb`, or undefined for "automatic" / unknown. */
export function resolveFileColor(color: FileColor, palette: string[]): string | undefined {
  if (!color) return undefined;
  let hex: string | undefined;
  if (typeof color.argb === "string" && /^[0-9A-Fa-f]{6,8}$/.test(color.argb)) {
    hex = color.argb.slice(-6);
  } else if (typeof color.theme === "number") {
    hex = palette[color.theme];
  } else if (typeof color.indexed === "number") {
    hex = INDEXED[color.indexed];
  }
  if (!hex) return undefined;
  const tint = typeof color.tint === "number" ? Math.max(-1, Math.min(1, color.tint)) : 0;
  return (tint ? applyTint(hex, tint) : `#${hex}`).toLowerCase();
}

/** A number format's colour name (`red`) as `#rrggbb`. */
export function formatColorHex(name: unknown): string | undefined {
  return typeof name === "string" ? FORMAT_COLORS[name.toLowerCase()] ?? (/^#[0-9a-f]{6}$/i.test(name) ? name.toLowerCase() : undefined) : undefined;
}

function channel(v: number): number {
  const c = v / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of an `[r, g, b]` colour. */
export function luminance(rgb: Rgb): number {
  return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2]);
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** "automatic" text on a filled cell: black or white, whichever reads better. */
export function autoTextOn(fillHex: string): string {
  const l = luminance(hexToRgb(fillHex));
  return contrast(l, 0) >= contrast(l, 1) ? "#000000" : "#ffffff";
}

/** A CSS `rgb(…)` / `rgba(…)` string (getComputedStyle) as `[r, g, b]`, or null. */
export function parseCssRgb(value: string): Rgb | null {
  const match = /rgba?\(\s*([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(value);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

const readableCache = new Map<string, string>();

/**
 * The file's colour, lifted just enough to read on a dark sheet surface
 * (4.5:1, or 3:1 for lines): authored dark text — navy headings, black
 * borders — would vanish on the dark theme otherwise. On a light surface the
 * colour is returned untouched: that is how the file looks in Excel.
 */
export function readableOnSurface(hex: string, surface: Rgb | null, minRatio = 4.5): string {
  if (!surface) return hex;
  const surfaceLum = luminance(surface);
  if (surfaceLum > 0.4) return hex;
  const key = `${hex}|${surface.join(",")}|${minRatio}`;
  const cached = readableCache.get(key);
  if (cached) return cached;
  const rgb = hexToRgb(hex);
  let out = hex;
  for (let step = 0; step <= 10; step += 1) {
    const mix = step / 10;
    const candidate: Rgb = [0, 1, 2].map((i) => rgb[i] + (255 - rgb[i]) * mix) as Rgb;
    out = rgbToHex(candidate);
    if (contrast(luminance(candidate), surfaceLum) >= minRatio) break;
  }
  if (readableCache.size > 2000) readableCache.clear();
  readableCache.set(key, out);
  return out;
}

/**
 * A fill as drawn on a dark sheet: a pale fill (the light greys and blues
 * banding most workbooks) would glare like a lamp on the dark theme, so it is
 * sunk towards the surface, keeping a hint of its hue. Strong fills (headers,
 * status colours) stay as the file has them. On a light surface: untouched.
 */
export function fillOnSurface(fillHex: string, surface: Rgb | null): { hex: string; sunk: boolean } {
  if (!surface || luminance(surface) > 0.4) return { hex: fillHex, sunk: false };
  const rgb = hexToRgb(fillHex);
  if (luminance(rgb) < 0.6) return { hex: fillHex, sunk: false };
  const mixed: Rgb = [0, 1, 2].map((i) => rgb[i] * 0.16 + surface[i] * 0.84) as Rgb;
  return { hex: rgbToHex(mixed), sunk: true };
}
