import { CalendarDays, Repeat, Timer, type LucideIcon } from "lucide-react";

import type { WorkflowsKey } from "@/features/workflows/lib/i18n";
import { WORKFLOW_KIND_TILE } from "@/shared/lib/workflowKinds";
import type { ScheduleKind, WorkflowContextConfig, WorkflowContextMode, WorkflowMemoryMode, WorkflowSchemaFieldType, WorkflowSchemaItemType } from "@/shared/lib/types";

/**
 * The workflow builder's constants: its controls' classes (the agent
 * builder's inspector look, so the two builders read as one tool), the
 * palette's groups, and the drag-and-drop type a palette item carries.
 */

/** A text field / select trigger, as in the agent builder's inspector. */
export const INPUT =
  "w-full rounded-xl border border-border/70 bg-background/70 px-3 py-2 text-sm text-foreground shadow-[inset_0_1px_0_hsl(var(--foreground)/0.02)] transition-[border-color,box-shadow] placeholder:text-muted-foreground/80 hover:border-border focus-visible:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 aria-[invalid=true]:border-destructive/60 aria-[invalid=true]:focus-visible:ring-destructive/25";

/** A compact field inside a row (a rule, a map entry). */
export const INPUT_SM =
  "w-full min-w-0 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 text-[13px] text-foreground transition-[border-color,box-shadow] placeholder:text-muted-foreground/70 hover:border-border focus-visible:border-primary/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/25 aria-[invalid=true]:border-destructive/60";

/**
 * The builder's look for a NumberField (shared/ui/number-field): the frame of
 * `INPUT` (its border, fill, hover and primary focus), on the field's wrapper.
 */
export const NUMBER_FIELD =
  "border-border/70 bg-background/70 shadow-[inset_0_1px_0_hsl(var(--foreground)/0.02)] [@media(hover:hover)]:hover:border-border focus-within:border-primary/50 focus-within:ring-primary/25 has-[input[aria-invalid=true]]:border-destructive/60";

export const SMALL_BUTTON =
  "inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:cursor-not-allowed disabled:opacity-50 [@media(pointer:coarse)]:min-h-11";

/**
 * "Add rule", "Add case", "Add entry": a quiet text action in the accent, not
 * another bordered box in a form that is already made of fields.
 */
export const ADD_BUTTON =
  "-ml-1.5 inline-flex min-h-[32px] items-center gap-1.5 rounded-lg px-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/[0.08] focus-ring disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:min-h-11";

export const ICON_BUTTON =
  "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:cursor-not-allowed disabled:opacity-40 [@media(pointer:coarse)]:size-11";

/** The top bar's pills (the agent builder's sizes). */
export const BAR_PRIMARY =
  "inline-flex flex-shrink-0 items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-[13px] font-semibold text-primary-foreground shadow-[0_8px_20px_-10px_hsl(var(--primary)/0.9)] transition-[background-color,transform,box-shadow] hover:bg-primary/90 active:scale-[0.98] focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-11";

export const BAR_SECONDARY =
  "inline-flex flex-shrink-0 items-center gap-1.5 rounded-full border border-border/60 bg-background/60 px-3 py-1.5 text-xs font-medium text-foreground transition-[background-color,transform] hover:bg-[hsl(var(--hover-surface))] active:scale-[0.98] focus-ring disabled:cursor-not-allowed disabled:opacity-60 [@media(pointer:coarse)]:min-h-11";

/**
 * A kind's icon tile (palette and drag ghost): its accent comes from
 * `--wf-accent` (set per item from `kindMeta`), a theme token, so it follows
 * light and dark.
 */
export const PALETTE_TILE = WORKFLOW_KIND_TILE;

/** The step picker's motion (a group folding). */
export const PALETTE_MOTION = {
  durationMs: 240,
  ease: [0.22, 1, 0.36, 1] as const,
  cssEase: "cubic-bezier(0.22, 1, 0.36, 1)",
};

/**
 * The step picker's groups, in order, with their headings (a group the
 * catalogue grows later goes last). `label` is a "workflows" key (plan 54).
 */
export const PALETTE_GROUPS: ReadonlyArray<{ id: string; label: WorkflowsKey }> = [
  { id: "trigger", label: "palette.group.trigger" },
  { id: "ai", label: "palette.group.ai" },
  { id: "data", label: "palette.group.data" },
  { id: "tools", label: "palette.group.tools" },
  { id: "flow", label: "palette.group.flow" },
  { id: "output", label: "palette.group.output" },
  { id: "developer", label: "palette.group.developer" },
];

/** The docked step picker's width over the canvas's right edge (px; `DockedPanel`). */
export const PICKER_WIDTH = 420;

/** A touch press held this long (ms), still, lifts a step (or opens the canvas menu). */
export const LONG_PRESS_MS = 450;

/** A touch that moves farther than this (px) before the long press is a pan, not a press. */
export const LONG_PRESS_TOLERANCE_PX = 10;

/**
 * A phone's first framing of its top → bottom graph never zooms out past this:
 * a fan-out wider than the screen stays readable and the user pans across it.
 */
export const TB_MIN_FIT_ZOOM = 0.75;

/** A mouse drag from the step picker starts once the pointer has moved this far (px). */
export const DRAG_START_PX = 5;

/** The builder header's quiet controls: a 44px touch target by an invisible hit area, desktop size kept. */
export const HEADER_HIT =
  "relative after:absolute after:left-1/2 after:top-1/2 after:h-11 after:min-w-11 after:w-full after:-translate-x-1/2 after:-translate-y-1/2 after:content-[''] [@media(pointer:fine)]:after:hidden";

/** The canvas's floating pill buttons (Add step, the command bar hint). */
export const FLOAT_PILL =
  "inline-flex h-9 items-center gap-1.5 rounded-full border border-border/70 bg-card/95 px-3 text-[13px] font-medium text-foreground shadow-[0_8px_24px_-16px_hsl(var(--foreground)/0.5)] backdrop-blur transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring";

/** The snap grid (px), as React Flow's `snapGrid`. */
export const SNAP_PX = 16;

/** The value types a run input may have. */
export const VALUE_TYPES = ["string", "number", "boolean", "object", "array"] as const;

/** The schedule trigger's kind tabs, in the order people reach for them (`label`: a "workflows" key). */
export const SCHEDULE_KIND_TABS: ReadonlyArray<{ id: ScheduleKind; label: WorkflowsKey; icon: LucideIcon }> = [
  { id: "one_off", label: "schedule.kind.once", icon: Timer },
  { id: "interval", label: "schedule.kind.interval", icon: Repeat },
  { id: "cron", label: "schedule.kind.cron", icon: CalendarDays },
];

/** One-click cron expressions for the schedule trigger's Custom tab (`label`: a "workflows" key). */
export const SCHEDULE_CRON_PRESETS: ReadonlyArray<{ label: WorkflowsKey; expr: string }> = [
  { label: "schedule.preset.weekdays", expr: "0 9 * * 1-5" },
  { label: "schedule.preset.daily", expr: "0 8 * * *" },
  { label: "schedule.preset.hourly", expr: "0 * * * *" },
];

/** An llm / code step's `context` when the config has none: the engine's default. */
export const DEFAULT_CONTEXT: WorkflowContextConfig = { mode: "previous", count: 3, steps: [] };

/** The context widget's choices, in the order people reach for them (`label`: a "workflows" key). */
export const CONTEXT_MODES: ReadonlyArray<{ value: WorkflowContextMode; label: WorkflowsKey }> = [
  { value: "previous", label: "context.mode.previous" },
  { value: "last", label: "context.mode.last" },
  { value: "steps", label: "context.mode.steps" },
  { value: "none", label: "context.mode.none" },
];

/** "Last steps": how many (the engine's bounds). */
export const CONTEXT_COUNT_MIN = 1;
export const CONTEXT_COUNT_MAX = 10;
/** "Pick steps": at most this many. */
export const CONTEXT_STEPS_MAX = 20;

/** The `inputs` key a code step's context arrives under in input.json (so `inputs` may not use it). */
export const CODE_CONTEXT_KEY = "steps";

/** The llm step's memory choices, as radio cards (`label` / `hint`: "workflows" keys). */
export const MEMORY_CHOICES: ReadonlyArray<{ value: WorkflowMemoryMode; label: WorkflowsKey; hint: WorkflowsKey }> = [
  { value: "continue", label: "memory.continue.label", hint: "memory.continue.hint" },
  { value: "fresh", label: "memory.fresh.label", hint: "memory.fresh.hint" },
];

/** "Share with: This step only" — a select can't hold an empty value, so the empty thread goes by this. */
export const OWN_THREAD = "__own__";

/** A conversation id (`thread`): the engine's pattern and length. */
export const THREAD_PATTERN = /^[A-Za-z0-9_-]*$/;
export const THREAD_MAX = 64;

/** The structured-output builder's property types. */
export const SCHEMA_FIELD_TYPES: ReadonlyArray<WorkflowSchemaFieldType> = [
  "string",
  "number",
  "integer",
  "boolean",
  "array",
  "object",
];

/** What a reply's list field may hold, item by item. */
export const SCHEMA_ITEM_TYPES: ReadonlyArray<WorkflowSchemaItemType> = ["string", "number", "integer", "boolean"];

/**
 * The reply builder's one "Type" choice, in words: a JSON type, a text field
 * with set values ("Choice"), or a list of one kind of value. `parse` splits
 * it back into the field's `type` / `itemType`. `label` is a "workflows" key.
 */
export const SCHEMA_KIND_OPTIONS: ReadonlyArray<{ value: string; label: WorkflowsKey }> = [
  { value: "string", label: "schema.kind.string" },
  { value: "choice", label: "schema.kind.choice" },
  { value: "number", label: "schema.kind.number" },
  { value: "integer", label: "schema.kind.integer" },
  { value: "boolean", label: "schema.kind.boolean" },
  { value: "array:string", label: "schema.kind.arrayString" },
  { value: "array:number", label: "schema.kind.arrayNumber" },
  { value: "array:integer", label: "schema.kind.arrayInteger" },
  { value: "array:boolean", label: "schema.kind.arrayBoolean" },
  { value: "array", label: "schema.kind.array" },
  { value: "object", label: "schema.kind.object" },
];

/** A structured-output property name: an identifier. */
export const SCHEMA_FIELD_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;

/**
 * A `{{path}}` chip in a template field: a quiet inline token that reads as
 * `Source › Field`, truncated so a long step name never widens the field.
 */
export const TEMPLATE_CHIP =
  "mx-px inline-flex max-w-[min(15rem,100%)] select-none items-center gap-1 whitespace-nowrap rounded-md bg-primary/[0.09] px-1.5 py-px align-baseline font-sans text-xs font-medium leading-[18px] text-primary shadow-[inset_0_0_0_1px_hsl(var(--primary)/0.14)]";

/** A chip whose path the field cannot read: its raw path, in the error colour. */
export const TEMPLATE_CHIP_INVALID =
  "mx-px inline-block max-w-[min(15rem,100%)] select-none truncate whitespace-nowrap rounded-md bg-destructive/10 px-1.5 py-px align-middle font-mono text-xs leading-[18px] text-destructive underline decoration-destructive/50 decoration-wavy underline-offset-2 shadow-[inset_0_0_0_1px_hsl(var(--destructive)/0.25)]";

/** A chip's source (the step's name): muted, and the first part to give way. */
export const TEMPLATE_CHIP_SOURCE = "min-w-0 max-w-[7rem] flex-shrink truncate text-primary/70";
export const TEMPLATE_CHIP_SEP = "flex-shrink-0 text-primary/40";


/** How long the tool step's tool list (`GET /v1/workflows/tools`) is reused before it is asked for again (ms). */
export const WORKFLOW_TOOLS_STALE_MS = 5 * 60 * 1000;

/** How long the user's workflow list for "After a workflow" and "After <source>" is reused (ms). */
export const WORKFLOW_LIST_STALE_MS = 60 * 1000;

/** The tool picker's group for the agents' own tools (a "workflows" key). */
export const TOOL_GROUP_BUILTIN: WorkflowsKey = "tools.groupBuiltin";

/** The tool picker's group for a gateway tool whose server is not known. */
export const TOOL_GROUP_MCP = "MCP";

/** Enter / exit for the small things a field reveals (its hint, a folded section). */
export const REVEAL = {
  initial: { opacity: 0, y: -4 },
  animate: { opacity: 1, y: 0, transition: { duration: 0.2, ease: "easeOut" } },
  exit: { opacity: 0, y: -2, transition: { duration: 0.13, ease: "easeIn" } },
} as const;
export const REVEAL_REDUCED = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: 0.01 } },
  exit: { opacity: 0, transition: { duration: 0.01 } },
} as const;

// ---- Notes (plan 50 R3) ----
/** The engine's caps on notes (`harness/workflows/spec.py`). */
export const MAX_NOTES = 30;
export const MAX_NOTE_CHARS = 2000;
/** A note's width (px): its default, and the range a resize keeps to (the engine's bounds). */
export const NOTE_WIDTH = { default: 236, min: 160, max: 560 } as const;
/** React Flow ids of notes: prefixed, so they never meet a step's id (a step id has no ":"). */
export const NOTE_FLOW_PREFIX = "note:";
/** What a new note says until it is edited (a "workflows" key: the note is written in the language on screen). */
export const NOTE_PLACEHOLDER: WorkflowsKey = "notes.placeholder";
