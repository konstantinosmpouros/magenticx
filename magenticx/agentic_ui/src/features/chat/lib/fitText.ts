/**
 * Shortens a text to the room it has, never inside a word. What fits is asked
 * of the caller (`FittedText` measures it), so this stays pure.
 */

/** A name before a colon says enough alone from this length on ("Naxos: …" does not). */
const MIN_NAME = 12;

/** "Heat pump vs gas boiler: cost and subsidies" → its part before the colon; null without one (a time, "9:00", is none). */
export function beforeColon(text: string): string | null {
  const name = /^(.+?)\s*:\s/.exec(text)?.[1] ?? "";
  return name.length >= MIN_NAME ? name : null;
}

/** As many whole words as fit, then "…"; at least the first. */
export function wholeWords(text: string, fits: (text: string) => boolean): string {
  const words = text.trim().split(/\s+/);
  const first = (count: number) => `${words.slice(0, count).join(" ").replace(/[\s,;:.(–—-]+$/, "")}…`;
  let most = 1;
  let few = 2;
  let many = words.length - 1;
  while (few <= many) {
    const middle = Math.floor((few + many) / 2);
    if (fits(first(middle))) {
      most = middle;
      few = middle + 1;
    } else many = middle - 1;
  }
  return first(most);
}
