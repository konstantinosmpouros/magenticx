/**
 * Where a workflow's steps stand on the card's board, and how they are wired.
 * Up to four steps in a row are modules with their names; anything longer or
 * with more branches is small modules, their icons only, so the whole workflow
 * is always seen and nothing is cut. A long chain without branches goes back
 * and forth in rows instead of shrinking to a line. Pure: px on a board of the
 * given size.
 */
import { miniGraph, type MiniGraphSpec } from "@/shared/lib/workflowMiniGraph";

export type BoardModule = { id: string; x: number; y: number };
export type BoardWire = {
  id: string;
  /** The step it leaves, whose colour it has. */
  from: string;
  path: string;
  /** When the signal passes it: the steps before it. */
  turn: number;
};

export type WorkflowBoard = {
  /** Modules with their names; else icons only. */
  named: boolean;
  width: number;
  height: number;
  modules: BoardModule[];
  wires: BoardWire[];
  /** Where the next step will most likely stand, while there is room for it. */
  next: { x: number; y: number } | null;
};

/** The named modules: at most this many side by side, and two on top of each other. */
const NAMED_COLUMNS = 4;
const NAMED_ROWS = 2;
const NAMED_HEIGHT = 66;
const NAMED_ROW_GAP = 16;
const EDGE = 16;

/** The small ones: as large as they fit, never larger than this. */
const SMALL = 36;
const SMALL_EDGE = 20;
/** The room between two small modules, in parts of one. */
const SMALL_GAP = 0.55;
/** A chain longer than this goes back and forth. */
const CHAIN_COLUMNS = 6;
const CHAIN_ROWS = 3;

type Cell = { id: string; column: number; row: number };

/** A wire from one module to another: straight, or with one soft step between two columns. */
function wirePath(a: BoardModule, b: BoardModule, width: number, height: number): string {
  const ya = a.y + height / 2;
  const yb = b.y + height / 2;
  if (Math.abs(a.x - b.x) < 1) return `M${a.x + width / 2} ${a.y + height}V${b.y}`;
  const back = b.x < a.x;
  const from = back ? a.x : a.x + width;
  const to = back ? b.x + width : b.x;
  if (Math.abs(ya - yb) < 1) return `M${from} ${ya}H${to}`;
  const middle = (from + to) / 2;
  const down = yb > ya ? 1 : -1;
  const across = back ? -1 : 1;
  const turn = Math.min(5, Math.abs(to - from) / 2, Math.abs(yb - ya) / 2);
  return [
    `M${from} ${ya}H${middle - across * turn}`,
    `Q${middle} ${ya} ${middle} ${ya + down * turn}V${yb - down * turn}`,
    `Q${middle} ${yb} ${middle + across * turn} ${yb}H${to}`,
  ].join("");
}

export function workflowBoard(spec: MiniGraphSpec, boardWidth: number, boardHeight: number): WorkflowBoard {
  const graph = miniGraph(spec);
  const count = graph.tiles.length;
  const inColumn = new Map<number, string[]>();
  for (const tile of graph.tiles) inColumn.set(tile.column, [...(inColumn.get(tile.column) ?? []), tile.id]);
  const columns = count ? graph.columns : 0;
  const rows = Math.max(0, ...[...inColumn.values()].map((ids) => ids.length));
  const named = columns <= NAMED_COLUMNS && rows <= NAMED_ROWS;
  const chain = rows === 1 && columns > CHAIN_COLUMNS;

  const perRow = chain ? Math.max(CHAIN_COLUMNS - 1, Math.ceil(count / CHAIN_ROWS)) : 0;
  const cells: Cell[] = graph.tiles.map((tile) => {
    if (chain) {
      const row = Math.floor(tile.column / perRow);
      const along = tile.column % perRow;
      return { id: tile.id, column: row % 2 ? perRow - 1 - along : along, row };
    }
    const peers = inColumn.get(tile.column)!;
    // A column with fewer steps stands in the middle of the board's height.
    return { id: tile.id, column: tile.column, row: peers.indexOf(tile.id) + (rows - peers.length) / 2 };
  });

  const across = named ? NAMED_COLUMNS : chain ? perRow : columns;
  const down = Math.max(1, chain ? Math.ceil(count / perRow) : rows);
  let width: number;
  let height: number;
  let columnStep: number;
  let rowStep: number;
  let edge: number;
  if (named) {
    edge = EDGE;
    const gap = boardWidth > 400 ? 26 : 18;
    width = (boardWidth - 2 * edge - (across - 1) * gap) / across;
    height = NAMED_HEIGHT;
    columnStep = width + gap;
    rowStep = height + NAMED_ROW_GAP;
  } else {
    edge = SMALL_EDGE;
    const room = (size: number, modules: number) => size / (modules + (modules - 1) * SMALL_GAP);
    width = Math.min(SMALL, room(boardWidth - 2 * edge, across), room(boardHeight - 24, down));
    height = width;
    columnStep = across > 1 ? Math.min((boardWidth - 2 * edge - width) / (across - 1), 96) : 0;
    rowStep = width * (1 + SMALL_GAP);
    edge = (boardWidth - width - (across - 1) * columnStep) / 2;
  }
  const top = (boardHeight - height - (down - 1) * rowStep) / 2;
  const at = (column: number, row: number) => ({ x: edge + column * columnStep, y: top + row * rowStep });
  const modules = cells.map((cell) => ({ id: cell.id, ...at(cell.column, cell.row) }));
  return {
    named,
    width,
    height,
    modules,
    wires: graph.links.map(({ from, to }) => ({
      id: `${modules[from]!.id}>${modules[to]!.id}`,
      from: modules[from]!.id,
      path: wirePath(modules[from]!, modules[to]!, width, height),
      turn: graph.tiles[from]!.column,
    })),
    next: named && columns < NAMED_COLUMNS ? at(columns, (down - 1) / 2) : null,
  };
}
