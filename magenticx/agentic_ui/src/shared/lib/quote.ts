/**
 * A part of an answer the user asks about: how it is read from the page, and
 * how it travels. It is sent as a Markdown quote in front of the question, in
 * the message's own text, so the agent, a shared page, an export and the phone
 * all read it with nothing of ours to know. Pure.
 */

/** The composer's quote: the passage, and whether its question goes to a side chat. */
export type ComposerQuote = { text: string; aside: boolean };

/** Enough to say which part is meant; the agent has the whole answer. */
const MAX_HEAD = 1300;
const MAX_TAIL = 700;

/** What is on the page but not in the text: citation pills, buttons, drawings. */
const NOT_TEXT = "[data-citation], button, svg, style, [aria-hidden='true']";
const BLOCKS = new Set([
  "P", "DIV", "LI", "UL", "OL", "H1", "H2", "H3", "H4", "H5", "H6", "PRE", "BLOCKQUOTE", "TABLE", "TR", "HR",
]);

function readNode(node: Node, inCode: boolean): string {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.textContent ?? "";
    return inCode ? text : text.replace(/\s+/g, " ");
  }
  if (node instanceof HTMLElement) {
    if (node.tagName === "BR") return "\n";
    // A formula is drawn twice; its source is the text.
    const formula = node.classList.contains("katex") ? node.querySelector("annotation")?.textContent : null;
    if (formula) return formula;
  }
  const code = inCode || node.nodeName === "PRE";
  const text = Array.from(node.childNodes, (child) => readNode(child, code)).join("");
  if (node.nodeName === "TD" || node.nodeName === "TH") return `${text} `;
  if (!BLOCKS.has(node.nodeName)) return text;
  return `\n${node.nodeName === "LI" ? "- " : ""}${text.trimStart()}\n`;
}

/** The passage by its two ends, cut between words, when it is longer than them; as it is otherwise. */
export function quoteEnds(text: string, head: number, tail: number): string {
  if (text.length <= head + tail) return text;
  const start = text.slice(0, head).replace(/(\s)\S*$/, "$1").trimEnd();
  const end = text.slice(-tail).replace(/^\S*(?=\s)/, "").trimStart();
  return `${start} …… ${end}`;
}

/** The selected passage as plain text, a line to each paragraph or list item. */
export function quotedText(range: Range): string {
  const part = range.cloneContents();
  part.querySelectorAll(NOT_TEXT).forEach((element) => element.remove());
  const text = readNode(part, false)
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .replace(/\n{2,}/g, "\n")
    .trim();
  return quoteEnds(text, MAX_HEAD, MAX_TAIL);
}

/** The message as it is sent: the quote, a blank line, the question. */
export const withQuote = (quote: string | null | undefined, text: string): string =>
  quote ? `${quote.split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")}\n\n${text}` : text;

/** The text of a draft that still opens with `quote`; null once the quote is gone from it. */
export function textUnderQuote(draft: string, quote: string | null): string | null {
  if (!quote) return null;
  const opening = withQuote(quote, "");
  if (draft.startsWith(opening)) return draft.slice(opening.length);
  return draft === opening.trimEnd() ? "" : null;
}

/** A user message in its two parts; `quote` is null when it does not open with one. */
export function splitQuote(content: string): { quote: string | null; text: string } {
  const lines = content.split("\n");
  const end = lines.findIndex((line) => !line.startsWith(">"));
  if (end === 0 || !content) return { quote: null, text: content };
  const quoted = end === -1 ? lines : lines.slice(0, end);
  return {
    quote: quoted.map((line) => line.replace(/^> ?/, "")).join("\n").trim() || null,
    text: end === -1 ? "" : lines.slice(end).join("\n").trim(),
  };
}
