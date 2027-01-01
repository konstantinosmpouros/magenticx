/**
 * What a live page looks like so far, read from the code the agent is writing:
 * which pieces its HTML has and the colours its style gives them. The card
 * draws it beside the code (`PageScene`), so the page is seen growing before
 * there is one to open. A rough picture, never the page: only what is written
 * counts, and null when nothing in the HTML can be drawn (a page its script
 * builds), where the card shows the code alone. Pure.
 */

/** A piece under the page's top: what it holds, as far as it is written. */
export type PageSketchPiece = { title: boolean; picture: boolean };

export type PageSketchColours = {
  /** The top of the page. */
  main: string;
  /** Words on the top. */
  onMain: string;
  ground: string;
  /** The pieces on the ground. */
  piece: string;
  ink: string;
};

export type PageSketch = {
  /** The page's top, once it has one, with its heading and the line under it. */
  top: { title: boolean; text: boolean } | null;
  pieces: PageSketchPiece[];
  /** Null until the style says them. */
  colours: PageSketchColours | null;
};

/** Two rows of three: more is under the edge of the picture. */
export const MAX_SKETCH_PIECES = 6;

const HIDDEN = /<!--[\s\S]*?(?:-->|$)|<(script|style|svg|head)\b[\s\S]*?(?:<\/\1\s*>|$)/gi;
const INLINE_STYLE = /<style\b[^>]*>([\s\S]*?)(?:<\/style\s*>|$)/gi;
const TAG = /<([a-z][a-z0-9]*)\b([^>]*)>/gi;

const TOP_NAME = /\b(?:hero|masthead|banner|jumbotron)\b/i;
const PIECE_NAME = /\b(?:card|tile|panel|stat|kpi|item|day|box)\b/i;
const PIECE_TAGS = new Set(["section", "article", "aside", "blockquote", "table", "form", "details", "canvas", "video", "figure"]);
const PICTURE_TAGS = new Set(["img", "canvas", "video", "picture"]);

const nameOf = (attributes: string): string => /\b(?:class|id)\s*=\s*["']?([^"'>]*)/i.exec(attributes)?.[1] ?? "";

/** The page's pieces in the order they are written; stops once the picture is full. */
function shapeOf(html: string): Pick<PageSketch, "top" | "pieces"> | null {
  const body = html.replace(HIDDEN, "");
  let top: PageSketch["top"] = null;
  const pieces: PageSketchPiece[] = [];
  /** The last piece has nothing in it yet, so a piece opened now is inside it: the same one. */
  let bare = false;
  for (const [, rawName, attributes] of body.matchAll(TAG)) {
    const tag = rawName.toLowerCase();
    const named = nameOf(attributes);
    if (tag === "header" || TOP_NAME.test(named)) {
      if (!pieces.length) top ??= { title: false, text: false };
      continue;
    }
    if (tag === "h1") {
      if (!pieces.length || !top) top = { title: true, text: top?.text ?? false };
      continue;
    }
    if (tag === "p" && top?.title && !pieces.length) {
      top = { title: true, text: true };
      continue;
    }
    const opens = PIECE_TAGS.has(tag) || PIECE_NAME.test(named) || (tag === "img" && !pieces.length && !top);
    if (opens && !bare) {
      if (pieces.length === MAX_SKETCH_PIECES) break;
      pieces.push({ title: false, picture: false });
      bare = true;
    }
    const last = pieces[pieces.length - 1];
    if (!last) continue;
    if (PICTURE_TAGS.has(tag)) {
      last.picture = true;
      bare = false;
    } else if (/^(?:h[2-6]|p|li|td|th|dt|label|summary|strong|span)$/.test(tag)) {
      last.title ||= tag !== "span" && tag !== "p";
      bare = false;
    }
  }
  return top || pieces.length ? { top, pieces } : null;
}

const NOT_A_COLOUR = new Set(["transparent", "inherit", "initial", "unset", "revert", "none", "currentcolor", "auto", "to"]);
/** One colour and nothing else: it goes into the card's own style, so no `url()` or second declaration can come along. */
const COLOUR = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})\b|\b(?:rgb|hsl|hwb|lab|lch|oklab|oklch)a?\(\s*[-\d.]+[-\d\s.,%/a-z]*\)/i;

const VARIABLE = /var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)/g;

/** The first colour of a CSS value (a gradient's first stop); null when it says none. */
function colourOf(value: string | undefined, variables: ReadonlyMap<string, string>): string | null {
  if (!value) return null;
  const plain = value.replace(VARIABLE, (_, name: string) => variables.get(name) ?? "");
  const exact = COLOUR.exec(plain);
  if (exact) return exact[0];
  for (const word of plain.replace(/[\w-]+\(|\)/g, ",").split(/[\s,]+/)) {
    if (/^[a-z]{3,20}$/i.test(word) && !NOT_A_COLOUR.has(word.toLowerCase())) return word;
  }
  return null;
}

type Rule = { selector: string; declarations: Map<string, string> };

function rulesOf(css: string): Rule[] {
  const rules: Rule[] = [];
  // The last rule may still be open: what it says so far counts.
  for (const [, selector, text] of css.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, "").matchAll(/([^{};]+)\{([^{}]*)(?:\}|$)/g)) {
    const declarations = new Map<string, string>();
    for (const line of text.split(";")) {
      const at = line.indexOf(":");
      if (at > 0) declarations.set(line.slice(0, at).trim().toLowerCase(), line.slice(at + 1).trim());
    }
    rules.push({ selector: selector.trim().toLowerCase(), declarations });
  }
  return rules;
}

/** The style's own variables, each followed to a plain value (a few steps deep, so a circle ends). */
function variablesOf(rules: readonly Rule[]): Map<string, string> {
  const variables = new Map<string, string>();
  for (const { declarations } of rules) {
    for (const [name, value] of declarations) if (name.startsWith("--") && !variables.has(name)) variables.set(name, value);
  }
  for (let pass = 0; pass < 3; pass += 1) {
    for (const [name, value] of variables) {
      if (!value.includes("var(")) continue;
      variables.set(name, value.replace(VARIABLE, (_, inner: string) => (inner === name ? "" : (variables.get(inner) ?? ""))));
    }
  }
  return variables;
}

/** Every alternative of a selector list, by its last part: what the rule is about. */
const targets = (selector: string): string[] => selector.split(",").map((one) => one.trim().split(/[\s>+~]+/).pop() ?? "");

function coloursOf(css: string): PageSketchColours | null {
  const rules = rulesOf(css);
  const variables = variablesOf(rules);
  const find = (about: RegExp, ...names: string[]): string | null => {
    for (const { selector, declarations } of rules) {
      if (!targets(selector).some((target) => about.test(target))) continue;
      for (const name of names) {
        const colour = colourOf(declarations.get(name), variables);
        if (colour) return colour;
      }
    }
    return null;
  };
  const named = (about: RegExp): string | null => {
    for (const [name, value] of variables) {
      const colour = about.test(name) ? colourOf(value, variables) : null;
      if (colour) return colour;
    }
    return null;
  };
  const top = /^(?:header|\.?[\w-]*(?:hero|masthead|banner))\b/;
  const main = find(top, "background", "background-color", "background-image") ?? named(/accent|primary|brand|main/);
  const ground = find(/^(?:body|html|:root)$/, "background", "background-color") ?? named(/^--(?:bg|background|paper|ground|surface)/);
  if (!main && !ground) return null;
  const ink = find(/^(?:body|html|:root)$/, "color") ?? named(/^--(?:ink|text|fg|foreground)/) ?? "black";
  const under = ground ?? "white";
  return {
    main: main ?? `color-mix(in srgb, ${under} 86%, ${ink})`,
    onMain: find(top, "color") ?? (main ? "white" : ink),
    ground: under,
    piece:
      find(/^(?:section|article|\.?[\w-]*(?:card|tile|panel|stat|box|day))\b/, "background", "background-color") ??
      `color-mix(in srgb, ${under} 93%, ${ink})`,
    ink,
  };
}

/** What the page has so far, from its HTML and its style files; null when nothing of it can be drawn. */
export function pageSketch(html: string, css: string): PageSketch | null {
  const shape = shapeOf(html);
  if (!shape) return null;
  const inline = [...html.matchAll(INLINE_STYLE)].map((match) => match[1]).join("\n");
  const style = `${css}\n${inline}`.trim();
  return { ...shape, colours: style ? coloursOf(style) : null };
}
