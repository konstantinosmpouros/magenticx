import type {
  WorkflowEdgeDef,
  WorkflowEdgeTone,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
} from "@/shared/lib/types";
import { errorBranchOf } from "./builder/stepSettings";

/**
 * The shared workflow node card's geometry and wiring — the pure half of
 * `components/workflow_parts/WorkflowNodeCard.tsx` and `WorkflowEdge.tsx`, so
 * the run view's graph and the builder's canvas lay out, size and connect
 * nodes the same way (and it is unit-tested without React Flow).
 *
 * A card is a header (icon tile, kind, label, status) and, for a node that
 * branches, one row per branch under it; each row carries its source handle on
 * the card's right edge. Flow runs left → right: the target handle sits on the
 * left edge, level with the header.
 */

/** React Flow node / edge `type` names the card and the edge register under. */
export const WORKFLOW_NODE_TYPE = "workflowNode";
/** The builder's sticky notes (plan 50 R3): their own React Flow node type. */
export const NOTE_NODE_TYPE = "workflowNote" as const;
export const WORKFLOW_EDGE_TYPE = "workflowEdge";

/** Card geometry (px). The header alone is the whole card for a node with no branches. */
export const NODE_CARD = {
  width: 240,
  headerHeight: 64,
  branchRowHeight: 24,
  /** Space above and below the branch rows (with the divider line). */
  branchPadding: 6,
} as const;

/**
 * The top → bottom card (a phone, plan 50 D3): narrower, its target handle on
 * top and its source handles along the bottom, the branch names in one row
 * under the header (each over its handle).
 */
export const NODE_CARD_TB = {
  width: 212,
  headerHeight: 60,
  branchRowHeight: 30,
} as const;

/** The card's height for a node with `branchCount` branches (`direction` TB: one row of them). */
export const nodeCardHeight = (branchCount: number, direction: "LR" | "TB" = "LR"): number => {
  if (direction === "TB") return NODE_CARD_TB.headerHeight + (branchCount > 0 ? NODE_CARD_TB.branchRowHeight : 0);
  return branchCount > 0
    ? NODE_CARD.headerHeight + NODE_CARD.branchPadding * 2 + branchCount * NODE_CARD.branchRowHeight
    : NODE_CARD.headerHeight;
};

/** Top → bottom: where branch `index` of `count`'s handle sits along the bottom (fraction of the width). */
export const branchHandleLeft = (index: number, count: number): number => (index + 0.5) / Math.max(1, count);

/** Where branch `index`'s source handle sits, from the card's top (the row's middle). */
export const branchHandleTop = (index: number): number =>
  NODE_CARD.headerHeight +
  NODE_CARD.branchPadding +
  index * NODE_CARD.branchRowHeight +
  NODE_CARD.branchRowHeight / 2;

/** The target handle (and a plain source handle): level with the header's middle. */
export const HEADER_HANDLE_TOP = NODE_CARD.headerHeight / 2;

/**
 * A source handle's id: the branch name, or none for a node's one plain
 * handle. An edge sets `sourceHandle` to this, so it leaves from its row.
 */
export const sourceHandleId = (branch: string | null | undefined): string | undefined =>
  branch || undefined;

/** Router case names from its config (`cases[].name`), ignoring anything malformed. */
function configCaseNames(config: Record<string, unknown>): string[] {
  const cases = config.cases;
  if (!Array.isArray(cases)) return [];
  return cases
    .map((entry) =>
      entry && typeof entry === "object" ? (entry as { name?: unknown }).name : undefined,
    )
    .filter((name): name is string => typeof name === "string" && name.trim().length > 0);
}

/** The kind's own branches: a router's case names, then the catalogue's fixed ones. */
function ownBranches(node: Pick<WorkflowNodeDef, "config">, kindInfo: WorkflowNodeKindInfo | null): string[] {
  const names: string[] = [];
  if (kindInfo?.dynamicBranches) names.push(...configCaseNames(node.config ?? {}));
  if (kindInfo) names.push(...kindInfo.branches);
  return names;
}

/**
 * The branches a node shows a handle for, in order: a dynamic-branch kind's
 * case names (a router's `cases`) first, then the catalogue's fixed branches,
 * then its `error` branch when it takes its error path (plan 50 R6), then any
 * branch an edge leaves it by that none of those lists — so every edge in the
 * spec always has a handle to start from, even while the catalogue loads.
 */
export function nodeBranches(
  node: Pick<WorkflowNodeDef, "id" | "config" | "settings">,
  kindInfo: WorkflowNodeKindInfo | null,
  edges: ReadonlyArray<Pick<WorkflowEdgeDef, "source" | "branch">> = [],
): string[] {
  const names: string[] = [];
  const add = (name: string | null | undefined) => {
    if (name && !names.includes(name)) names.push(name);
  };
  ownBranches(node, kindInfo).forEach(add);
  add(errorBranchOf(node, kindInfo));
  edges.filter((edge) => edge.source === node.id).forEach((edge) => add(edge.branch));
  return names;
}

/**
 * Whether a node leaves by plain (branch-less) connections: a kind that does
 * not branch. With an error path it has both: its plain output and `error`.
 */
export const nodeHasPlainOut = (
  node: Pick<WorkflowNodeDef, "config">,
  kindInfo: WorkflowNodeKindInfo | null,
): boolean => ownBranches(node, kindInfo).length === 0;

/** An edge's tone from its overlay flags (the strongest wins). */
export const edgeTone = (flags: {
  taken?: boolean;
  running?: boolean;
  failed?: boolean;
  untaken?: boolean;
}): WorkflowEdgeTone => {
  if (flags.running) return "running";
  if (flags.failed) return "failed";
  if (flags.taken) return "taken";
  if (flags.untaken) return "untaken";
  return "idle";
};

/** Px the text must gain back before a card shows more of it again (no flicker at the edge). */
export const ICON_ONLY_HYSTERESIS_PX = 4;

/** How much of its text a card shows: kind + title, the title alone, or none (icon-only). */
export type CardTextFit = "full" | "title" | "icon";

const FIT_RANK: Record<CardTextFit, number> = { full: 0, title: 1, icon: 2 };

/**
 * A card's stepped text fallback — never a half-truncated "SE…": the kind
 * label and the title when both fit (`kind`, `title`: their full widths) in
 * the text column (`available`), else the title alone, else icon-only. A
 * level showing more than the current one (`was`) needs `hysteresis` px to
 * spare, so a card at the edge does not flicker. `kind` 0: no kind line. No
 * layout yet (all 0, e.g. jsdom): full.
 */
export function cardTextFit(
  was: CardTextFit,
  { available, kind, title }: { available: number; kind: number; title: number },
  hysteresis: number = ICON_ONLY_HYSTERESIS_PX,
): CardTextFit {
  if (kind <= 0 && title <= 0) return "full";
  const levels: Array<[CardTextFit, number]> = [
    ["full", Math.max(kind, title)],
    ["title", title],
  ];
  for (const [level, needed] of levels) {
    const slack = FIT_RANK[level] < FIT_RANK[was] ? hysteresis : 0;
    if (needed <= available - slack) return level;
  }
  return "icon";
}
