import {
  AlignHorizontalJustifyStart,
  ArrowRightLeft,
  ClipboardCopy,
  ClipboardPaste,
  CirclePlay,
  Copy,
  CopyPlus,
  Eraser,
  ChevronsDownUp,
  ChevronsUpDown,
  Focus,
  LayoutGrid,
  PencilLine,
  Pin,
  PinOff,
  Play,
  Plus,
  Power,
  Redo2,
  Scan,
  Spline,
  SquareArrowOutUpRight,
  SquareDashedMousePointer,
  SquarePlus,
  StickyNote,
  StretchHorizontal,
  Trash2,
  Undo2,
  Unlink,
  Wand2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";

import type {
  WorkflowCanvasMenuSection,
  WorkflowCanvasMenuTarget,
  WorkflowLayoutDirection,
} from "@/shared/lib/types";
import { MAX_NOTES } from "./consts";

/**
 * The canvas menu's rows per target (plan 50 §3.2.1): one list feeds the
 * desktop's Radix context menu and the phone's long-press sheet. Pure, so the
 * rows per target are unit-tested.
 *
 * Pin output / Unpin (P), Execute step and Run from here (test) are R7's
 * test runs: Pin is off for a kind that picks a path (it can't be pinned);
 * Execute and Run from here are off while a test is starting.
 * Turn off / Turn on (D, R6) turns the step — or every picked step whose kind
 * can be turned off — off, or back on when all of them already are; disabled
 * when none of them can be. Notes and Orientation are R3's: Add note
 * stops at the cap, Collapse notes shows once there are notes, and a phone
 * (always top to bottom, D3) cannot change the orientation; Straighten and
 * Compact are left to right only.
 *
 * The run view passes `mode: "view"` (`CanvasViewMenuContext`): the same
 * list, filtered to read-only rows — fit, zoom, a view-only orientation,
 * Open in editor, Copy run ID, Run again; on a step, Open step details and
 * Copy step output.
 */

export type CanvasMenuActions = {
  addStep: () => void;
  paste: () => void;
  undo: () => void;
  redo: () => void;
  tidy: () => void;
  straighten: () => void;
  compact: () => void;
  align: (ids: string[]) => void;
  distribute: (ids: string[]) => void;
  fit: () => void;
  zoom100: () => void;
  zoomToSelection: () => void;
  selectAll: () => void;
  clear: () => void;
  open: (nodeId: string) => void;
  rename: (nodeId: string) => void;
  duplicate: (nodeIds: string[]) => void;
  copy: (nodeId: string) => void;
  remove: (nodeIds: string[], edgeIds: string[]) => void;
  insertOnEdge: (edgeId: string) => void;
  addNote: () => void;
  editNote: (noteId: string) => void;
  removeNote: (noteId: string) => void;
  toggleNotes: () => void;
  setDirection: (direction: WorkflowLayoutDirection) => void;
  /** Turn the steps off, or back on (D). */
  toggleOff: (nodeIds: string[]) => void;
  /** Pin the step's last output, or unpin it (P). */
  togglePin: (nodeId: string) => void;
  /** Execute the step alone (a test run, start = stop = step). */
  execute: (nodeId: string) => void;
  /** Continue the newest finished run from the step, on the draft (a test run). */
  runFromHere: (nodeId: string) => void;
};

export type CanvasMenuContext = {
  /** The builder's canvas (the default); the run view passes `CanvasViewMenuContext`. */
  mode?: "edit";
  target: WorkflowCanvasMenuTarget;
  canUndo: boolean;
  canRedo: boolean;
  /** A step was copied (Ctrl C): Paste has something. */
  hasClip: boolean;
  isEmpty: boolean;
  /** The steps picked now (Align / Distribute / Zoom to selection on the canvas menu). */
  selectedNodeIds: string[];
  direction: WorkflowLayoutDirection;
  /** How many notes the spec has, and whether they are folded to one line. */
  noteCount: number;
  notesCollapsed: boolean;
  /** A phone: the orientation is fixed (top to bottom) and notes are read only. */
  mobile: boolean;
  /** Whether steps `ids` are off ("off": all of them), on, or can't be turned off (null). */
  offStateOf: (ids: string[]) => "on" | "off" | null;
  /** Whether a step has a pinned output, has none, or can't have one (null: it picks a path). */
  pinStateOf: (id: string) => "pinned" | "unpinned" | null;
  /** A test run is starting: Execute step and Run from here wait. */
  testing: boolean;
  actions: CanvasMenuActions;
};

/** What the run view's read-only menu can do (plan 50: right-click in the run view). */
export type CanvasViewMenuActions = {
  fit: () => void;
  zoomIn: () => void;
  zoomOut: () => void;
  zoom100: () => void;
  /** The view's own orientation (not saved to the spec). */
  setDirection: (direction: WorkflowLayoutDirection) => void;
  openEditor: () => void;
  copyRunId: () => void;
  /** The header's Run ▸ (its dialog): a test of the draft when the workflow is not live. */
  runAgain: () => void;
  openStep: (nodeId: string) => void;
  copyOutput: (nodeId: string) => void;
};

/**
 * The run view's menu context: the same list, read only — only the view's
 * own rows (fit, zoom, orientation, open, copy, run again), never an edit.
 */
export type CanvasViewMenuContext = {
  mode: "view";
  target: WorkflowCanvasMenuTarget;
  isEmpty: boolean;
  direction: WorkflowLayoutDirection;
  /** A phone: the orientation is fixed (top to bottom). */
  mobile: boolean;
  /** A run is shown (Copy run ID). */
  hasRun: boolean;
  /** The view can open the builder. */
  canEdit: boolean;
  /** There is something to run (the live spec, or the draft before a first Publish). */
  canRun: boolean;
  /** Never published: Run ▸ runs a test of the draft. */
  notLive: boolean;
  /** Whether the step ran in the shown run, and whether that run has an output for it. */
  stepStateOf: (nodeId: string) => { ran: boolean; hasOutput: boolean };
  actions: CanvasViewMenuActions;
};

type MenuItem = WorkflowCanvasMenuSection["items"][number];

/** Fit to view: shared by the builder's and the run view's menu. */
const fitItem = (isEmpty: boolean, fit: () => void): MenuItem => ({
  id: "fit", label: "Fit to view", icon: Scan, kbd: "1", disabled: isEmpty, onSelect: fit,
});

/** Zoom to 100%: shared by both menus. */
const zoom100Item = (zoom100: () => void): MenuItem => ({
  id: "zoom-100", label: "Zoom to 100%", icon: ZoomIn, kbd: "0", onSelect: zoom100,
});

/** Orientation (a radio submenu): shared by both menus; a phone is always top to bottom. */
const orientationItem = (
  direction: WorkflowLayoutDirection,
  mobile: boolean,
  setDirection: (direction: WorkflowLayoutDirection) => void,
): MenuItem => ({
  id: "orientation",
  label: "Orientation",
  icon: ArrowRightLeft,
  disabled: mobile,
  sub: {
    value: direction,
    onChange: (value) => setDirection(value === "TB" ? "TB" : "LR"),
    options: [
      { id: "LR", label: "Left → right" },
      { id: "TB", label: "Top → bottom" },
    ],
  },
});

/** The run view's read-only rows: a step's own, else the canvas's (an edge reads as the canvas). */
function viewSections(ctx: CanvasViewMenuContext): WorkflowCanvasMenuSection[] {
  const { target, actions } = ctx;
  if (target.type === "node") {
    const id = target.id;
    const step = ctx.stepStateOf(id);
    return [
      {
        items: [
          { id: "open-step", label: "Open step details", icon: SquareArrowOutUpRight, kbd: "↵", disabled: !step.ran, onSelect: () => actions.openStep(id) },
          { id: "copy-output", label: "Copy step output", icon: ClipboardCopy, disabled: !step.hasOutput, onSelect: () => actions.copyOutput(id) },
        ],
      },
    ];
  }
  return [
    {
      items: [
        fitItem(ctx.isEmpty, actions.fit),
        { id: "zoom-in", label: "Zoom in", icon: ZoomIn, kbd: "+", onSelect: actions.zoomIn },
        { id: "zoom-out", label: "Zoom out", icon: ZoomOut, kbd: "−", onSelect: actions.zoomOut },
        zoom100Item(actions.zoom100),
      ],
    },
    { label: "Layout", items: [orientationItem(ctx.direction, ctx.mobile, actions.setDirection)] },
    {
      items: [
        { id: "open-editor", label: "Open in editor", icon: PencilLine, disabled: !ctx.canEdit, onSelect: actions.openEditor },
        { id: "copy-run-id", label: "Copy run ID", icon: Copy, disabled: !ctx.hasRun, onSelect: actions.copyRunId },
        { id: "run-again", label: ctx.notLive ? "Test run" : "Run again", icon: Play, disabled: !ctx.canRun, onSelect: actions.runAgain },
      ],
    },
  ];
}

/** The Turn off / Turn on row for steps `ids`. */
function turnOffItem(ctx: CanvasMenuContext, ids: string[]): WorkflowCanvasMenuSection["items"][number] {
  const state = ctx.offStateOf(ids);
  return {
    id: "turn-off",
    label: state === "off" ? "Turn on" : "Turn off",
    icon: Power,
    kbd: "D",
    disabled: state === null,
    onSelect: () => ctx.actions.toggleOff(ids),
  };
}

/** The Pin output / Unpin row for step `id`. */
function pinItem(ctx: CanvasMenuContext, id: string): WorkflowCanvasMenuSection["items"][number] {
  const state = ctx.pinStateOf(id);
  return {
    id: "pin",
    label: state === "pinned" ? "Unpin" : "Pin output",
    icon: state === "pinned" ? PinOff : Pin,
    kbd: "P",
    disabled: state === null,
    onSelect: () => ctx.actions.togglePin(id),
  };
}

/** The menu's title (the phone sheet's heading). */
export function canvasMenuTitle(target: WorkflowCanvasMenuTarget): string {
  if (target.type === "node") return target.label;
  if (target.type === "edge") return "Connection";
  if (target.type === "note") return "Note";
  if (target.type === "selection") return `${target.nodeIds.length} steps`;
  return "Canvas";
}

export function canvasMenuSections(ctx: CanvasMenuContext | CanvasViewMenuContext): WorkflowCanvasMenuSection[] {
  if (ctx.mode === "view") return viewSections(ctx);
  const { target, actions } = ctx;
  if (target.type === "node") {
    const id = target.id;
    return [
      {
        items: [
          { id: "open", label: "Open", icon: SquareArrowOutUpRight, kbd: "↵", onSelect: () => actions.open(id) },
          { id: "rename", label: "Rename", icon: PencilLine, kbd: "F2", onSelect: () => actions.rename(id) },
        ],
      },
      {
        items: [
          { id: "duplicate", label: "Duplicate", icon: CopyPlus, kbd: "Ctrl D", onSelect: () => actions.duplicate([id]) },
          { id: "copy", label: "Copy", icon: Copy, kbd: "Ctrl C", onSelect: () => actions.copy(id) },
        ],
      },
      {
        items: [
          pinItem(ctx, id),
          turnOffItem(ctx, [id]),
          { id: "execute", label: "Execute step", icon: Play, disabled: ctx.testing, onSelect: () => actions.execute(id) },
          {
            id: "run-from-here",
            label: "Run from here (test)",
            icon: CirclePlay,
            disabled: ctx.testing,
            onSelect: () => actions.runFromHere(id),
          },
        ],
      },
      {
        items: [
          { id: "delete", label: "Delete", icon: Trash2, kbd: "Del", destructive: true, onSelect: () => actions.remove([id], []) },
        ],
      },
    ];
  }
  if (target.type === "note") {
    const id = target.id;
    return [
      { items: [{ id: "edit-note", label: "Edit note", icon: PencilLine, kbd: "↵", disabled: ctx.mobile, onSelect: () => actions.editNote(id) }] },
      {
        items: [
          { id: "delete-note", label: "Delete note", icon: Trash2, kbd: "Del", destructive: true, disabled: ctx.mobile, onSelect: () => actions.removeNote(id) },
        ],
      },
    ];
  }
  if (target.type === "edge") {
    const id = target.id;
    return [
      { items: [{ id: "insert", label: "Insert step here", icon: SquarePlus, onSelect: () => actions.insertOnEdge(id) }] },
      {
        items: [
          { id: "delete-edge", label: "Delete connection", icon: Unlink, destructive: true, onSelect: () => actions.remove([], [id]) },
        ],
      },
    ];
  }
  if (target.type === "selection") {
    const { nodeIds, edgeIds } = target;
    return [
      {
        items: [
          { id: "align", label: "Align", icon: AlignHorizontalJustifyStart, disabled: nodeIds.length < 2, onSelect: () => actions.align(nodeIds) },
          { id: "distribute", label: "Distribute", icon: StretchHorizontal, disabled: nodeIds.length < 3, onSelect: () => actions.distribute(nodeIds) },
        ],
      },
      {
        items: [
          { id: "duplicate", label: "Duplicate", icon: CopyPlus, kbd: "Ctrl D", disabled: !nodeIds.length, onSelect: () => actions.duplicate(nodeIds) },
          turnOffItem(ctx, nodeIds),
        ],
      },
      {
        items: [
          { id: "delete", label: "Delete", icon: Trash2, kbd: "Del", destructive: true, onSelect: () => actions.remove(nodeIds, edgeIds) },
        ],
      },
    ];
  }
  const picked = ctx.selectedNodeIds;
  const tb = ctx.direction === "TB";
  return [
    {
      items: [
        { id: "add-step", label: "Add step…", icon: Plus, kbd: "N", onSelect: actions.addStep },
        { id: "add-note", label: "Add note", icon: StickyNote, kbd: "⇧S", disabled: ctx.mobile || ctx.noteCount >= MAX_NOTES, onSelect: actions.addNote },
        { id: "paste", label: "Paste", icon: ClipboardPaste, kbd: "Ctrl V", disabled: !ctx.hasClip, onSelect: actions.paste },
      ],
    },
    {
      items: [
        { id: "undo", label: "Undo", icon: Undo2, kbd: "Ctrl Z", disabled: !ctx.canUndo, onSelect: actions.undo },
        { id: "redo", label: "Redo", icon: Redo2, kbd: "Ctrl ⇧ Z", disabled: !ctx.canRedo, onSelect: actions.redo },
      ],
    },
    {
      label: "Layout",
      items: [
        { id: "tidy", label: "Tidy up (auto-arrange)", icon: LayoutGrid, disabled: ctx.isEmpty, onSelect: actions.tidy },
        orientationItem(ctx.direction, ctx.mobile, actions.setDirection),
        {
          id: "restructure",
          label: "Restructure",
          icon: Wand2,
          disabled: ctx.isEmpty,
          items: [
            { id: "straighten", label: "Straighten branches", icon: Spline, disabled: tb, onSelect: actions.straighten },
            { id: "compact", label: "Compact spacing", icon: StretchHorizontal, disabled: tb, onSelect: actions.compact },
            { id: "align", label: "Align selection", icon: AlignHorizontalJustifyStart, disabled: picked.length < 2, onSelect: () => actions.align(picked) },
            { id: "distribute", label: "Distribute selection", icon: StretchHorizontal, disabled: picked.length < 3, onSelect: () => actions.distribute(picked) },
          ],
        },
        ...(ctx.noteCount
          ? [
              {
                id: "toggle-notes",
                label: ctx.notesCollapsed ? "Expand notes" : "Collapse notes",
                icon: ctx.notesCollapsed ? ChevronsUpDown : ChevronsDownUp,
                onSelect: actions.toggleNotes,
              },
            ]
          : []),
      ],
    },
    {
      items: [
        fitItem(ctx.isEmpty, actions.fit),
        zoom100Item(actions.zoom100),
        { id: "zoom-selection", label: "Zoom to selection", icon: Focus, disabled: !picked.length, onSelect: actions.zoomToSelection },
      ],
    },
    {
      items: [
        { id: "select-all", label: "Select all", icon: SquareDashedMousePointer, kbd: "Ctrl A", disabled: ctx.isEmpty, onSelect: actions.selectAll },
        { id: "clear", label: "Clear canvas", icon: Eraser, destructive: true, disabled: ctx.isEmpty, onSelect: actions.clear },
      ],
    },
  ];
}
