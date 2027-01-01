/**
 * Text that grows while the agent writes it (a file, a page's code, a command):
 * only its newest part is drawn, and nothing in it is highlighted, so a token
 * costs the same at the start of a file and at its 50,000th character. Pure.
 */

/** A line without end (a long paragraph, minified code) is cut here: more than any live pane shows. */
const MAX_TAIL_CHARS = 2400;

/** The newest `lines` lines of `text`. */
export function newestLines(text: string, lines: number): string {
  const least = Math.max(0, text.length - MAX_TAIL_CHARS);
  let at = text.length;
  for (let seen = 0; seen < lines; seen += 1) {
    at = at > 0 ? text.lastIndexOf("\n", at - 1) : -1;
    if (at < least) return text.slice(least);
  }
  return text.slice(at + 1);
}

/** How many lines `text` has; a last line break opens no new one. */
export function countLines(text: string): number {
  if (!text) return 0;
  let count = 1;
  for (let at = text.indexOf("\n"); at >= 0 && at < text.length - 1; at = text.indexOf("\n", at + 1)) count += 1;
  return count;
}
