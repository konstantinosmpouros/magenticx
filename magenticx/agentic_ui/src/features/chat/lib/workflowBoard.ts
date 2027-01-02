/**
 * Where a workflow's steps stand on the card's board, and how they are wired.
 * Each step is a tile with its words under it, as long as they can be read: as
 * many columns as have room for them on this board (five on a wide card, four
 * on a phone), two rows at most. A chain that needs more goes on in a second row,
 * read from the left like the first. Anything longer or with more branches is
 * tiles alone, as large as they fit, so the whole workflow is always seen and
 * nothing is cut; such a chain goes back and forth. Pure: px on a board of the
 * given size.
 */
import { miniGraph, type MiniGraphSpec } from "@/shared/lib/workflowMiniGraph";

type Point = { x: number; y: number };
/** A tile, by its top left corner. */
export type BoardModule = Point & { id: string };
export type BoardWire = {
  id: string;
  path: string;
  /** Its two ends, on the edges of the tiles. */
  ports: [Point, Point];
  /** When the signal passes it: the steps before it. */
  turn: number;
};

export type WorkflowBoard = {
  /** A tile's edge. */
  size: number;
  /** The room for the words under a tile, centred on it; null: the tiles have none. */
  caption: { width: number; lines: number } | null;
  modules: BoardModule[];
  wires: BoardWire[];
  /** Where the next step will most likely stand, while there is room for it. */
  next: Point | null;
};

/** The narrowest and the widest column whose words can be read (px). */
const COLUMN_MIN = 84;
const COLUMN_MAX = 104;
const EDGE = 6;
/** The tiles with words: in one row, and in two. */
const ONE_ROW = { size: 40, lines: 4, height: 112 };
const TWO_ROWS = { size: 34, lines: 2, height: 69 };
const ROW_GAP = 13;

/** The tiles alone: as large as they fit, never larger than this. */
const SMALL = 36;
const SMALL_EDGE = 20;
/** The room between two of them, in parts of one. */
const SMALL_GAP = 0.55;
/** A chain longer than this goes back and forth. */
const CHAIN_COLUMNS = 6;
const CHAIN_ROWS = 3;

type Cell = { id: string; column: number; row: number };

/** A line through `points` whose corners are soft. */
function softPath(points: readonly Point[], radius: number): string {
  const between = (from: Point, to: Point, by: number): Point => {
    const length = Math.hypot(to.x - from.x, to.y - from.y) || 1;
    return { x: from.x + ((to.x - from.x) * by) / length, y: from.y + ((to.y - from.y) * by) / length };
  };
  const length = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);
  const last = points.length - 1;
  const parts = [`M${points[0]!.x} ${points[0]!.y}`];
  for (let i = 1; i < last; i += 1) {
    const [before, corner, after] = [points[i - 1]!, points[i]!, points[i + 1]!];
    const turn = Math.min(radius, length(before, corner) / 2, length(corner, after) / 2);
    const start = between(corner, before, turn);
    const end = between(corner, after, turn);
    parts.push(`L${start.x} ${start.y}Q${corner.x} ${corner.y} ${end.x} ${end.y}`);
  }
  parts.push(`L${points[last]!.x} ${points[last]!.y}`);
  return parts.join("");
}

/** The way from one tile to another; `half`: half the room between two columns, where a line may go up and down. */
function wirePoints(a: BoardModule, b: BoardModule, size: number, half: number, wrapAt: number | null): Point[] {
  const middle = size / 2;
  const ya = a.y + middle;
  const yb = b.y + middle;
  if (Math.abs(a.x - b.x) < 1) {
    return yb > ya ? [{ x: a.x + middle, y: a.y + size }, { x: a.x + middle, y: b.y }] : [{ x: a.x + middle, y: a.y }, { x: a.x + middle, y: b.y + size }];
  }
  if (b.x < a.x && wrapAt !== null) {
    // On to the next row: round the end of this one, between the two, and in from the left.
    const right = a.x + size + half;
    const left = b.x - half;
    return [
      { x: a.x + size, y: ya },
      { x: right, y: ya },
      { x: right, y: wrapAt },
      { x: left, y: wrapAt },
      { x: left, y: yb },
      { x: b.x, y: yb },
    ];
  }
  const back = b.x < a.x;
  const from = { x: back ? a.x : a.x + size, y: ya };
  const to = { x: back ? b.x + size : b.x, y: yb };
  if (Math.abs(ya - yb) < 1) return [from, to];
  // It changes rows just before the tile it goes to, never through another's words.
  const turn = to.x + (back ? half : -half);
  return [from, { x: turn, y: ya }, { x: turn, y: yb }, to];
}

export function workflowBoard(spec: MiniGraphSpec, boardWidth: number, boardHeight: number): WorkflowBoard {
  const graph = miniGraph(spec);
  const count = graph.tiles.length;
  const inColumn = new Map<number, string[]>();
  for (const tile of graph.tiles) inColumn.set(tile.column, [...(inColumn.get(tile.column) ?? []), tile.id]);
  const columns = count ? graph.columns : 0;
  const rows = Math.max(0, ...[...inColumn.values()].map((ids) => ids.length));
  const fit = Math.max(1, Math.floor((boardWidth - 2 * EDGE) / COLUMN_MIN));
  const chain = rows <= 1;
  const words = chain ? columns <= 2 * fit : rows <= 2 && columns <= fit;

  /** A chain's columns when it takes several rows; 0: every step stands in its own column. */
  const perRow = words
    ? columns > fit
      ? Math.ceil(columns / 2)
      : 0
    : chain && columns > CHAIN_COLUMNS
      ? Math.max(CHAIN_COLUMNS - 1, Math.ceil(count / CHAIN_ROWS))
      : 0;
  const cells: Cell[] = graph.tiles.map((tile) => {
    if (perRow) {
      const row = Math.floor(tile.column / perRow);
      const along = tile.column % perRow;
      return { id: tile.id, column: !words && row % 2 ? perRow - 1 - along : along, row };
    }
    const peers = inColumn.get(tile.column)!;
    // A column with fewer steps stands in the middle of the board's height.
    return { id: tile.id, column: tile.column, row: peers.indexOf(tile.id) + (rows - peers.length) / 2 };
  });

  const across = Math.max(1, perRow || columns);
  const down = Math.max(1, perRow ? Math.ceil(columns / perRow) : rows);
  let size: number;
  let columnStep: number;
  let rowStep: number;
  let height: number;
  const look = down > 1 ? TWO_ROWS : ONE_ROW;
  if (words) {
    size = look.size;
    height = look.height;
    columnStep = Math.min(COLUMN_MAX, (boardWidth - 2 * EDGE) / across);
    rowStep = height + ROW_GAP;
  } else {
    const room = (length: number, tiles: number) => length / (tiles + (tiles - 1) * SMALL_GAP);
    size = Math.min(SMALL, room(boardWidth - 2 * SMALL_EDGE, across), room(boardHeight - 24, down));
    height = size;
    columnStep = across > 1 ? Math.min((boardWidth - 2 * SMALL_EDGE - size) / (across - 1), 96) : 0;
    rowStep = size * (1 + SMALL_GAP);
  }
  const left = (boardWidth - size - (across - 1) * columnStep) / 2;
  const top = (boardHeight - height - (down - 1) * rowStep) / 2;
  const at = (column: number, row: number) => ({ x: left + column * columnStep, y: top + row * rowStep });
  const modules = cells.map((cell) => ({ id: cell.id, ...at(cell.column, cell.row) }));
  const half = (columnStep - size) / 2;
  const ahead = at(columns, 0);
  return {
    size,
    caption: words ? { width: columnStep - 10, lines: look.lines } : null,
    modules,
    wires: graph.links.map(({ from, to }) => {
      const a = modules[from]!;
      const wrapAt = words && perRow ? a.y + height + ROW_GAP / 2 : null;
      const points = wirePoints(a, modules[to]!, size, half, wrapAt);
      return {
        id: `${a.id}>${modules[to]!.id}`,
        path: softPath(points, 7),
        ports: [points[0]!, points[points.length - 1]!],
        turn: graph.tiles[from]!.column,
      };
    }),
    next: words && down === 1 && ahead.x + size + EDGE <= boardWidth ? ahead : null,
  };
}
