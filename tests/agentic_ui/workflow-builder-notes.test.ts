// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";

import catalogJson from "./fixtures/workflow-catalog.json";
import type { WorkflowNodeDef, WorkflowNodeKindInfo, WorkflowSpec } from "@/shared/lib/types";
import { WorkflowSchema } from "@/shared/lib/schemas";
import { createNode, draftReducer, newNoteId, normalizeSpec } from "@/features/workflows/lib/builder/draft";
import {
  flowToSpec,
  layoutSpec,
  nextNodePosition,
  noteFlowId,
  noteIdOf,
  notesToFlow,
  phoneNotePositions,
  specToFlow,
} from "@/features/workflows/lib/builder/flow";
import { kindInfoOf } from "@/features/workflows/lib/builder/graph";
import { placeStep } from "@/features/workflows/lib/builder/placement";
import { canvasMenuSections, canvasMenuTitle, type CanvasMenuActions, type CanvasMenuContext } from "@/features/workflows/lib/builder/canvasMenu";
import { canvasTargetAt } from "@/features/workflows/lib/builder/canvasTargets";
import { MAX_NOTES } from "@/features/workflows/lib/builder/consts";
import { NOTE_NODE_TYPE } from "@/features/workflows/lib/nodeCard";

/**
 * Notes and orientation in the spec (plan 50 R3): the wire shape read and
 * written back unchanged, the draft's note actions, the saved direction
 * driving the auto-layout, the canvas menu's note and orientation rows.
 */

const catalog = catalogJson as unknown as WorkflowNodeKindInfo[];

const step = (id: string, kind: string, x: number, y = 0): WorkflowNodeDef => ({
  id,
  kind,
  label: null,
  config: {},
  position: { x, y },
});

const example = (): WorkflowSpec => ({
  version: 1,
  name: "Triage",
  description: "",
  inputs: [],
  nodes: [step("trigger", "trigger.manual", 0), step("fetch", "fetch", 320), step("check", "condition", 640)],
  edges: [
    { id: "e1", source: "trigger", target: "fetch", branch: null },
    { id: "e2", source: "fetch", target: "check", branch: null },
  ],
  notes: [],
  layout: { direction: "LR" },
});

const handlers = { onText: vi.fn(), onWidth: vi.fn(), onDelete: vi.fn(), onEditingChange: vi.fn() };

describe("notes and orientation on the wire", () => {
  it("a workflow's notes and layout are read, and a legacy spec gets the defaults", () => {
    const wire = {
      id: "wf-1",
      name: "Triage",
      spec: {
        version: 1,
        name: "Triage",
        nodes: [],
        edges: [],
        notes: [{ id: "note-1", text: "**Why** this", position: { x: 10, y: -150 }, width: 300 }, { id: "", text: "x" }],
        layout: { direction: "TB" },
      },
    };
    const parsed = WorkflowSchema.parse(wire);
    expect(parsed.spec?.notes).toEqual([{ id: "note-1", text: "**Why** this", position: { x: 10, y: -150 }, width: 300 }]);
    expect(parsed.spec?.layout).toEqual({ direction: "TB" });

    const legacy = WorkflowSchema.parse({ id: "wf-2", name: "Old", spec: { version: 1, name: "Old", nodes: [], edges: [] } });
    expect(legacy.spec?.notes).toEqual([]);
    expect(legacy.spec?.layout).toEqual({ direction: "LR" });
  });

  it("normalizeSpec always sends notes (width null when unset) and the direction", () => {
    const spec = { ...example(), notes: undefined, layout: undefined } as unknown as WorkflowSpec;
    const sent = normalizeSpec(spec);
    expect(sent.notes).toEqual([]);
    expect(sent.layout).toEqual({ direction: "LR" });
    const withNote = normalizeSpec({
      ...example(),
      notes: [{ id: "n", text: "hi", position: { x: 1, y: 2 }, width: null }],
      layout: { direction: "TB" },
    });
    expect(withNote.notes).toEqual([{ id: "n", text: "hi", position: { x: 1, y: 2 }, width: null }]);
    expect(withNote.layout).toEqual({ direction: "TB" });
  });

  it("notes go to the canvas as `note:` nodes behind the steps and come back with their moves", () => {
    const spec: WorkflowSpec = {
      ...example(),
      notes: [
        { id: "note-1", text: "Why", position: { x: 0, y: -160 }, width: null },
        { id: "note-2", text: "How", position: { x: 400, y: -160 }, width: 320 },
      ],
    };
    const notes = notesToFlow(spec, { handlers });
    expect(notes.map((node) => node.id)).toEqual(["note:note-1", "note:note-2"]);
    expect(notes.every((node) => node.type === NOTE_NODE_TYPE && node.connectable === false && node.zIndex === -1)).toBe(true);
    expect(notes[0]!.width).toBe(236);
    expect(notes[1]!.width).toBe(320);
    expect(noteIdOf("note:note-2")).toBe("note-2");
    expect(noteIdOf("fetch")).toBeNull();

    const { nodes, edges } = specToFlow(spec, {
      catalog,
      issueCounts: new Map(),
      errorNodes: new Set(),
      selection: { nodes: [], edges: [] },
      onDeleteNode: vi.fn(),
      onDeleteEdge: vi.fn(),
    } as unknown as Parameters<typeof specToFlow>[1]);
    const moved = [
      ...nodes,
      ...notes.map((node) => (node.id === noteFlowId("note-1") ? { ...node, position: { x: 48, y: -208 } } : node)),
    ];
    const back = flowToSpec(spec, moved, edges);
    expect(back.notes?.[0]?.position).toEqual({ x: 48, y: -208 });
    expect(back.notes?.[1]).toEqual(spec.notes?.[1]);
    expect(back.nodes).toEqual(spec.nodes);
  });

  it("a phone stacks the notes above its graph, read only", () => {
    const spec: WorkflowSpec = {
      ...example(),
      notes: [
        { id: "a", text: "", position: { x: 999, y: 999 }, width: null },
        { id: "b", text: "", position: { x: 999, y: 999 }, width: null },
      ],
    };
    const positions = phoneNotePositions(spec, { trigger: { x: 20, y: 100 }, fetch: { x: 40, y: 300 } });
    expect(positions.a).toEqual({ x: 20, y: -200 });
    expect(positions.b).toEqual({ x: 20, y: -50 });
    const flow = notesToFlow(spec, { positions, readOnly: true, handlers });
    expect(flow.every((node) => node.data.readOnly && node.deletable === false)).toBe(true);
  });
});

describe("the draft's note actions", () => {
  const withNotes = (): WorkflowSpec =>
    draftReducer(example(), { type: "add-note", note: { id: "note-1", text: "Hello", position: { x: 0, y: 0 }, width: null } });

  it("add, edit, resize, move, remove: each its own change; ids never repeat", () => {
    let spec = withNotes();
    expect(spec.notes).toHaveLength(1);
    expect(newNoteId(spec)).toBe("note-2");
    spec = draftReducer(spec, { type: "update-note", id: "note-1", patch: { text: "## Plan" } });
    spec = draftReducer(spec, { type: "update-note", id: "note-1", patch: { width: 400 } });
    spec = draftReducer(spec, { type: "move-notes", positions: { "note-1": { x: 32, y: 48 } } });
    expect(spec.notes?.[0]).toEqual({ id: "note-1", text: "## Plan", position: { x: 32, y: 48 }, width: 400 });
    // The steps are untouched.
    expect(spec.nodes).toEqual(example().nodes);
    spec = draftReducer(spec, { type: "remove-notes", ids: ["note-1"] });
    expect(spec.notes).toEqual([]);
  });

  it("nothing changed: the same spec (no undo step)", () => {
    const spec = withNotes();
    expect(draftReducer(spec, { type: "update-note", id: "note-1", patch: { text: "Hello" } })).toBe(spec);
    expect(draftReducer(spec, { type: "remove-notes", ids: ["nope"] })).toBe(spec);
    expect(draftReducer(spec, { type: "set-direction", direction: "LR" })).toBe(spec);
  });

  it("orientation is saved, and Tidy up lays out that way", () => {
    const spec = draftReducer(example(), { type: "set-direction", direction: "TB" });
    expect(spec.layout).toEqual({ direction: "TB" });
    const tb = layoutSpec(spec, catalog);
    // Top → bottom: each step below the one before, in one column.
    expect(tb.fetch!.y).toBeGreaterThan(tb.trigger!.y);
    expect(tb.check!.y).toBeGreaterThan(tb.fetch!.y);
    expect(tb.fetch!.x).toBe(tb.trigger!.x);
    const lr = layoutSpec(example(), catalog);
    expect(lr.fetch!.x).toBeGreaterThan(lr.trigger!.x);
    expect(lr.fetch!.y).toBe(lr.trigger!.y);
  });

  it("top → bottom: a new step goes below, an inserted one pushes the rest down", () => {
    const base = draftReducer(example(), { type: "set-direction", direction: "TB" });
    const spec = draftReducer(base, { type: "move-nodes", positions: layoutSpec(base, catalog) });
    const below = nextNodePosition(spec, "check");
    const check = spec.nodes.find((node) => node.id === "check")!;
    expect(below.y).toBeGreaterThan(check.position.y);

    const node = createNode(spec, "wait", kindInfoOf(catalog, "wait"), { x: 0, y: 0 });
    const placed = placeStep(spec, catalog, node, { type: "edge", edgeId: "e2" });
    expect(placed.ok).toBe(true);
    if (!placed.ok) return;
    const next = draftReducer(spec, placed.action);
    const fetchY = next.nodes.find((entry) => entry.id === "fetch")!.position.y;
    const insertedY = next.nodes.find((entry) => entry.id === placed.node.id)!.position.y;
    const checkY = next.nodes.find((entry) => entry.id === "check")!.position.y;
    expect(insertedY).toBeGreaterThan(fetchY);
    expect(checkY).toBeGreaterThan(insertedY);
    expect(checkY).toBeGreaterThan(check.position.y);
  });
});

describe("canvas menu: notes and orientation", () => {
  const actions = (): CanvasMenuActions => ({
    addStep: vi.fn(),
    paste: vi.fn(),
    undo: vi.fn(),
    redo: vi.fn(),
    tidy: vi.fn(),
    straighten: vi.fn(),
    compact: vi.fn(),
    align: vi.fn(),
    distribute: vi.fn(),
    fit: vi.fn(),
    zoom100: vi.fn(),
    zoomToSelection: vi.fn(),
    selectAll: vi.fn(),
    clear: vi.fn(),
    open: vi.fn(),
    rename: vi.fn(),
    duplicate: vi.fn(),
    copy: vi.fn(),
    remove: vi.fn(),
    insertOnEdge: vi.fn(),
    addNote: vi.fn(),
    editNote: vi.fn(),
    removeNote: vi.fn(),
    toggleNotes: vi.fn(),
    setDirection: vi.fn(),
    toggleOff: vi.fn(),
    togglePin: vi.fn(),
    execute: vi.fn(),
    runFromHere: vi.fn(),
  });
  const menu = (target: Parameters<typeof canvasMenuSections>[0]["target"], extra: Partial<CanvasMenuContext> = {}) => {
    const acts = actions();
    const sections = canvasMenuSections({
      target,
      canUndo: false,
      canRedo: false,
      hasClip: false,
      isEmpty: false,
      selectedNodeIds: [],
      direction: "LR",
      noteCount: 0,
      notesCollapsed: false,
      mobile: false,
      offStateOf: () => "on",
      pinStateOf: () => "unpinned",
      testing: false,
      actions: acts,
      ...extra,
    });
    const items = sections.flatMap((section) => section.items);
    const all = items.flatMap((item) => [item, ...(item.items ?? [])]);
    return { acts, items, byId: (id: string) => all.find((item) => item.id === id) };
  };

  it("a note: edit, delete", () => {
    const { acts, items, byId } = menu({ type: "note", id: "note-1" });
    expect(items.map((item) => item.id)).toEqual(["edit-note", "delete-note"]);
    byId("edit-note")!.onSelect!();
    expect(acts.editNote).toHaveBeenCalledWith("note-1");
    byId("delete-note")!.onSelect!();
    expect(acts.removeNote).toHaveBeenCalledWith("note-1");
    expect(canvasMenuTitle({ type: "note", id: "note-1" })).toBe("Note");
  });

  it("Add note stops at the cap; Collapse notes shows once there are notes", () => {
    const none = menu({ type: "pane" });
    none.byId("add-note")!.onSelect!();
    expect(none.acts.addNote).toHaveBeenCalled();
    expect(none.byId("toggle-notes")).toBeUndefined();
    expect(menu({ type: "pane" }, { noteCount: MAX_NOTES }).byId("add-note")?.disabled).toBe(true);
    const some = menu({ type: "pane" }, { noteCount: 2 });
    expect(some.byId("toggle-notes")?.label).toBe("Collapse notes");
    some.byId("toggle-notes")!.onSelect!();
    expect(some.acts.toggleNotes).toHaveBeenCalled();
    expect(menu({ type: "pane" }, { noteCount: 2, notesCollapsed: true }).byId("toggle-notes")?.label).toBe("Expand notes");
  });

  it("Orientation sets the direction; top → bottom turns off Straighten and Compact; a phone changes neither", () => {
    const lr = menu({ type: "pane" });
    expect(lr.byId("orientation")?.sub?.value).toBe("LR");
    lr.byId("orientation")!.sub!.onChange("TB");
    expect(lr.acts.setDirection).toHaveBeenCalledWith("TB");
    expect(lr.byId("straighten")?.disabled).toBeFalsy();
    const tb = menu({ type: "pane" }, { direction: "TB" });
    expect(tb.byId("straighten")?.disabled).toBe(true);
    expect(tb.byId("compact")?.disabled).toBe(true);
    const phone = menu({ type: "pane" }, { mobile: true, direction: "TB" });
    expect(phone.byId("orientation")?.disabled).toBe(true);
    expect(phone.byId("add-note")?.disabled).toBe(true);
  });

  it("a right-click on a note targets the note, never a step", () => {
    const node = document.createElement("div");
    node.className = "react-flow__node";
    node.dataset.id = "note:note-1";
    const inner = document.createElement("p");
    node.appendChild(inner);
    expect(canvasTargetAt(inner, { nodes: ["note:note-1", "fetch"], edges: [] }, (id) => id)).toEqual({
      type: "note",
      id: "note-1",
    });
  });
});
