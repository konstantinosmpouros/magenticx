import type { WorkflowDetailTab } from "@/shared/lib/types";
import type { WorkflowsKey } from "@/features/workflows/lib/i18n";

/**
 * The workflow view's constants: the details tabs, the graph's framing, and
 * the pill buttons its header and empty state share (consts belong in lib/,
 * not in a `*_parts/` component file).
 */

/** The details tabs; `label` is a "workflows" key, resolved with `t()` at render. */
export const DETAIL_TABS: ReadonlyArray<{ id: WorkflowDetailTab; label: WorkflowsKey }> = [
  { id: "output", label: "view.tabs.output" },
  { id: "input", label: "view.tabs.input" },
  { id: "state", label: "view.tabs.saved" },
  { id: "tools", label: "view.tabs.toolCalls" },
];

/** Room kept round the graph when it is framed (px): clear of the corner buttons. */
export const GRAPH_FIT_PADDING = 56;

/** The framing's room at the bottom (px): clear of the zoom pill in its corner (36px, 16px up) and a gap. */
export const GRAPH_FIT_BOTTOM = 64;

/**
 * The narrowest canvas a side panel may leave (px). Where the canvas and a
 * docked panel cannot both fit, the panel turns into a sheet over the canvas
 * instead (the run view's Result, the builder's step picker and history).
 */
export const CANVAS_MIN_WIDTH = 420;

/**
 * Never framed smaller than this: a big graph overflows (and pans) rather
 * than shrinking its cards past reading.
 */
export const GRAPH_FIT_MIN_ZOOM = 0.5;

type FitPadding = `${number}px`;

/**
 * React Flow's framing: the whole graph, never zoomed past 1:1 nor below
 * `GRAPH_FIT_MIN_ZOOM`. `rightInset` is what covers the canvas's right edge
 * (the builder's open inspector drawer), `bottomInset` its bottom edge (the
 * run sheet) and `leftInset` its left edge (the
 * builder's expanded step palette, an overlay), so the graph frames between.
 */
export const graphFitView = (rightInset = 0, leftInset = 0, bottomInset = 0) => ({
  padding: {
    top: `${GRAPH_FIT_PADDING}px` as FitPadding,
    bottom: `${GRAPH_FIT_BOTTOM + Math.max(0, Math.round(bottomInset))}px` as FitPadding,
    left: `${GRAPH_FIT_PADDING + Math.max(0, Math.round(leftInset))}px` as FitPadding,
    right: `${GRAPH_FIT_PADDING + Math.max(0, Math.round(rightInset))}px` as FitPadding,
  },
  minZoom: GRAPH_FIT_MIN_ZOOM,
  maxZoom: 1,
});

export const GRAPH_FIT_VIEW = graphFitView();

/**
 * The run view's motion: one ease and a few durations (s) for every panel
 * transition — tabs, a step opening, cards unfolding — so they move as one.
 * Reduced motion turns the movement off (fades stay, instantly).
 */
export const VIEW_MOTION = {
  ease: [0.22, 1, 0.36, 1] as const,
  fast: 0.16,
  base: 0.24,
  slow: 0.34,
  /** How far content slides in (px). */
  shift: 14,
  /** The gap between staggered items (s), and the most items that stagger. */
  stagger: 0.035,
  staggerMax: 12,
} as const;

/** The run view's side panel width (px): its bounds, default and keyboard step. */
export const RUN_PANEL_WIDTH = { min: 340, max: 760, initial: 420, step: 24 } as const;

/**
 * The phone's run sheet (plan 50 R8): its peek height (px; the summary line
 * and the handle) and how much of the view it covers open.
 */
export const RUN_SHEET = { peek: 112, openShare: 0.74 } as const;

/** The run panel keeps at least this share of the window for the graph. */
export const RUN_PANEL_MAX_SHARE = 0.6;

/** Where the run panel's width is remembered on this device. */
export const RUN_PANEL_WIDTH_STORAGE_KEY = "magenticx:workflow-view:panel-width";

/** JSON trees open this many levels deep (1: the top level only); deeper levels start folded. */
export const JSON_OPEN_DEPTH = 2;

/** Long strings in a value tree are clamped past this many characters (or lines), with "Show more". */
export const JSON_STRING_PREVIEW = 280;
export const JSON_STRING_LINES = 4;

/** A value tree shows this many entries of an object or list at a time ("Show 20 more"). */
export const TREE_PAGE_SIZE = 20;

/** A step's value panel: the folding tree, or the exact payload as JSON ("workflows" keys). */
export const VALUE_MODES = [
  { id: "tree", label: "view.valueMode.tree" },
  { id: "raw", label: "view.valueMode.raw" },
] as const;

/** The usual reason phrase of the statuses a fetch step meets most (protocol text, kept as HTTP spells it). */
export const HTTP_STATUS_TEXT: Readonly<Record<number, string>> = {
  200: "OK",
  201: "Created",
  202: "Accepted",
  204: "No Content",
  301: "Moved Permanently",
  302: "Found",
  304: "Not Modified",
  307: "Temporary Redirect",
  308: "Permanent Redirect",
  400: "Bad Request",
  401: "Unauthorized",
  403: "Forbidden",
  404: "Not Found",
  405: "Method Not Allowed",
  408: "Request Timeout",
  409: "Conflict",
  410: "Gone",
  413: "Payload Too Large",
  415: "Unsupported Media Type",
  422: "Unprocessable Content",
  429: "Too Many Requests",
  500: "Internal Server Error",
  501: "Not Implemented",
  502: "Bad Gateway",
  503: "Service Unavailable",
  504: "Gateway Timeout",
};

/** A status chip's tone (always paired with an icon and text, never colour alone). */
export const TONE_CHIP = {
  success: "bg-success/15 text-success",
  info: "bg-info/15 text-info",
  warning: "bg-warning/15 text-warning",
  error: "bg-destructive/[0.12] text-destructive",
  muted: "bg-muted text-muted-foreground",
} as const;

/** The filled primary pill (Run ▸), as on the Automations page. */
export const PRIMARY_BUTTON =
  "inline-flex min-h-[2.5rem] flex-shrink-0 items-center gap-1.5 rounded-full bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground shadow-[0_8px_20px_-10px_hsl(var(--primary)/0.9)] transition-[background-color,transform,box-shadow] hover:bg-primary/90 active:scale-[0.98] disabled:pointer-events-none disabled:opacity-60 focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background [@media(pointer:coarse)]:min-h-11";

/** The outlined secondary pill (run picker, Cancel, Try again). */
export const SECONDARY_BUTTON =
  "inline-flex min-h-[2.5rem] flex-shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-card/60 px-3.5 py-2 text-sm font-medium text-foreground transition-colors disabled:pointer-events-none disabled:opacity-60 focus-ring [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:min-h-11";

/** A small icon-only button (copy, fold). */
export const ICON_BUTTON =
  "inline-flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors focus-ring [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hover:text-foreground [@media(pointer:coarse)]:size-11";

/** The History panel's soft surface: the agent history's SoftPanel, rounded and faintly tinted. */
export const HISTORY_PANEL = "rounded-[1.4rem] bg-muted/30";

/** The History panel's row actions: the secondary pill with tighter padding and text for the narrow drawer. */
export const HISTORY_ROW_BUTTON =
  "inline-flex min-h-[2.5rem] flex-shrink-0 items-center gap-1.5 rounded-full border border-border/70 bg-card/60 px-3 py-1.5 text-[13px] font-medium text-foreground transition-colors disabled:pointer-events-none disabled:opacity-60 focus-ring [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:min-h-11";

/**
 * Whether the new-workflow start page offers "Build it with the agent"
 * (plan 50): on since the Workflow builder agent shipped (R10).
 */
export const DESCRIBE_IT_ENABLED = true;


/**
 * A canvas card's or edge's own button (a step's delete, the "+" past a
 * handle, an edge's insert / delete): the size of the builder header's icon
 * buttons (28px, a 14px icon), round, with a 44px invisible touch target
 * (`touch-hit`) that never grows the visible button.
 */
export const CANVAS_TOOL_BUTTON =
  "touch-hit relative flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full focus-ring";
