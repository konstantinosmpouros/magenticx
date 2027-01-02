/**
 * The measures of a Deep research's book, which its contents (`ResearchBook`) and
 * the light on them (`BookSky`) share: the light ends on the edges of a row, so
 * both must agree where the rows are.
 */

/** The cover beside the contents (px), the card's height, and where the rows begin. */
export const BOOK = { cover: 176, height: 354, top: 12 } as const;

/** The plan's own limit. */
export const MAX_ROWS = 6;

/** What the rows have together (px): room for two lines in each, and more air in a short plan's. */
const ROWS = MAX_ROWS * 46;
const TALLEST = 57;

/** The height of one row (px) in a plan of `count` questions. */
export const rowHeight = (count: number): number => Math.min(TALLEST, Math.floor(ROWS / Math.max(1, count)));
