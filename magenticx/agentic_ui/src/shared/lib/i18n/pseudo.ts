/**
 * The pseudo-locale `en-XA` (plan 54): English made visibly foreign so a
 * screenshot shows at a glance what is not translated (plain English) and what
 * will clip in a longer language (every string ~35% longer, in ⟦ ⟧).
 * Placeholders (`{{name}}`) and tags (`<link>`) are kept intact.
 */

const ACCENTED: Record<string, string> = {
  a: "á",
  b: "ƀ",
  c: "ç",
  d: "ð",
  e: "é",
  f: "ƒ",
  g: "ĝ",
  h: "ĥ",
  i: "í",
  j: "ĵ",
  k: "ķ",
  l: "ļ",
  m: "ɱ",
  n: "ñ",
  o: "ó",
  p: "þ",
  q: "ǫ",
  r: "ŕ",
  s: "š",
  t: "ţ",
  u: "ú",
  v: "ṽ",
  w: "ŵ",
  x: "ẋ",
  y: "ý",
  z: "ž",
  A: "Á",
  B: "Ɓ",
  C: "Ç",
  D: "Ð",
  E: "É",
  F: "Ƒ",
  G: "Ĝ",
  H: "Ĥ",
  I: "Í",
  J: "Ĵ",
  K: "Ķ",
  L: "Ļ",
  M: "Ṁ",
  N: "Ñ",
  O: "Ó",
  P: "Þ",
  Q: "Ǫ",
  R: "Ŕ",
  S: "Š",
  T: "Ţ",
  U: "Ú",
  V: "Ṽ",
  W: "Ŵ",
  X: "Ẋ",
  Y: "Ý",
  Z: "Ž",
};

// Placeholders and tags pass through untouched; everything else is accented.
const PROTECTED = /(\{\{[^}]*\}\}|<\/?[A-Za-z0-9]+\s*\/?>)/;

/** One string, pseudo-localised. */
export function pseudoLocalize(text: string): string {
  const body = text
    .split(PROTECTED)
    .map((part, index) =>
      index % 2 === 1 ? part : part.replace(/[A-Za-z]/g, (ch) => ACCENTED[ch] ?? ch),
    )
    .join("");
  const padding = "·".repeat(Math.ceil(text.length * 0.35));
  return `⟦${body}${padding}⟧`;
}

/** A whole catalogue, pseudo-localised (nested objects included). */
export function pseudoCatalogue(catalogue: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(catalogue)) {
    if (typeof value === "string") out[key] = pseudoLocalize(value);
    else if (value && typeof value === "object")
      out[key] = pseudoCatalogue(value as Record<string, unknown>);
    else out[key] = value;
  }
  return out;
}
