/**
 * A text file's first lines as a preview's "page" (an Artifacts grid card, a
 * chat artifact tile): the heading the file opens with, then a few lines of
 * its body, as plain text.
 *
 * Why its own small parser and not the chat's Markdown renderer: a tile only
 * needs a glance of the words (a few dozen per card, for many cards at once),
 * so the common Markdown syntax is stripped rather than rendered — headings,
 * emphasis, code ticks, quotes, list markers, links and images, fences, rules
 * and front matter. Data and code files (`raw`) keep their lines as written:
 * there, the syntax IS the content.
 *
 * The input is the head of the file (a byte slice), so its last character
 * may be a cut multi-byte sequence; the decoder's replacement character is
 * dropped.
 */
import { SNIPPET_BODY_LINES } from "@/shared/lib/consts";

/** A body line longer than this is cut: the page shows one visual line per line anyway. */
const MAX_LINE_CHARS = 160;

const HEADING = /^\s{0,3}#{1,6}\s+/;
const FENCE = /^\s*(```|~~~)/;
const RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s*(>\s?)+/;
const LIST_MARKER = /^\s*([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?/;
const IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const LINK = /\[([^\]]+)\]\([^)]*\)/g;
const REFERENCE_LINK = /\[([^\]]+)\]\[[^\]]*\]/g;
const STRONG = /(\*\*|__)(.+?)\1/g;
const EMPHASIS = /(^|[^\w*])\*(?!\s)([^*]+?)\*(?!\w)/g;
const CODE_TICKS = /`+/g;
const HTML_TAG = /<\/?[a-zA-Z][^>]*>/g;

/** One line of Markdown as the plain words it shows. */
export function stripMarkdownLine(line: string): string {
  return line
    .replace(HEADING, "")
    .replace(QUOTE, "")
    .replace(LIST_MARKER, "")
    .replace(IMAGE, "$1")
    .replace(LINK, "$1")
    .replace(REFERENCE_LINK, "$1")
    .replace(STRONG, "$2")
    .replace(EMPHASIS, "$1$2")
    .replace(CODE_TICKS, "")
    .replace(HTML_TAG, "")
    .replace(/\s+/g, " ")
    .trim();
}

const clip = (line: string) => (line.length > MAX_LINE_CHARS ? line.slice(0, MAX_LINE_CHARS) : line);

/**
 * The page a card shows for a file's head: `heading` is the Markdown heading
 * the file opens with (null when it opens with prose), `lines` the body
 * lines after it, blank lines dropped. `raw` (code, JSON, CSV) keeps every
 * line as written and never has a heading.
 */
export function pageSnippet(head: string, { raw = false }: { raw?: boolean } = {}) {
  const text = head.replace(/�+$/, "").replace(/\r\n?/g, "\n");
  let source = text.split("\n");

  if (raw) {
    const lines = source.map((line) => clip(line.replace(/\s+$/, ""))).filter((line) => line.trim() !== "");
    return { heading: null, lines: lines.slice(0, SNIPPET_BODY_LINES) };
  }

  // YAML front matter is metadata, not the page.
  if (source[0]?.trim() === "---") {
    const end = source.findIndex((line, i) => i > 0 && line.trim() === "---");
    if (end > 0) source = source.slice(end + 1);
  }

  let heading: string | null = null;
  const lines: string[] = [];
  for (const line of source) {
    if (lines.length >= SNIPPET_BODY_LINES) break;
    if (FENCE.test(line) || RULE.test(line)) continue;
    const words = stripMarkdownLine(line);
    if (!words) continue;
    if (heading === null && lines.length === 0 && HEADING.test(line)) {
      heading = clip(words);
      continue;
    }
    lines.push(clip(words));
  }
  return { heading, lines };
}
