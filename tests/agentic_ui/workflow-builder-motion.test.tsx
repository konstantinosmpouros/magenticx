// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { typeTemplate } from "./templateField";

/**
 * The workflow builder's motion: the step editor is an overlay (opening or
 * closing it never re-frames or moves the graph; an issue picked centres its
 * step once); typing in the editor, a tooltip, or the
 * server's verdict arriving moves nothing (no view call, no editor remount,
 * only the edited step's card changes); the step picker is an overlay too
 * (opening it never resizes the canvas or moves the graph), and its search
 * filters the steps; and a real resize of the canvas (the app sidebar, the window)
 * keeps the graph still on screen while a mere observer call does nothing.
 * React Flow is a stand-in whose view calls are spies.
 */

const api = vi.hoisted(() => ({
  getProviderModels: vi.fn(async () => []),
  getWorkflowCatalog: vi.fn(),
  validateWorkflow: vi.fn(async () => ({ ok: true, errors: [] })),
  createWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(async () => undefined),
  getWorkflow: vi.fn(),
}));

const view = vi.hoisted(() => ({
  viewport: { x: 10, y: 20, zoom: 1 },
  fitView: vi.fn(async () => true),
  setViewport: vi.fn(async () => true),
  setCenter: vi.fn(async () => true),
  /** Every `nodes` array React Flow was handed, in order. */
  nodeProps: [] as Array<Array<{ id: string }>>,
}));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

vi.mock("@xyflow/react", () => {
  type MockNode = { id: string; type: string; data: unknown };
  const ReactFlow = ({
    nodes,
    nodeTypes,
    onSelectionChange,
  }: {
    nodes: MockNode[];
    nodeTypes: Record<string, (props: { id: string; data: unknown }) => JSX.Element>;
    onSelectionChange?: (selection: { nodes: MockNode[]; edges: unknown[] }) => void;
  }) => {
    if (view.nodeProps[view.nodeProps.length - 1] !== nodes) view.nodeProps.push(nodes);
    return (
    <div data-testid="react-flow">
      {nodes.map((node) => {
        const NodeView = nodeTypes[node.type];
        return (
          <div
            key={node.id}
            className={`react-flow__node react-flow__node-${node.type}`}
            data-id={node.id}
            onClick={() => onSelectionChange?.({ nodes: [node], edges: [] })}
          >
            <NodeView id={node.id} data={node.data} />
          </div>
        );
      })}
    </div>
    );
  };
  return {
    ReactFlow,
    ReactFlowProvider: ({ children }: { children: JSX.Element }) => children,
    useReactFlow: () => ({
      fitView: view.fitView,
      setViewport: view.setViewport,
      setCenter: view.setCenter,
      getViewport: () => view.viewport,
      screenToFlowPosition: (point: { x: number; y: number }) => point,
      zoomIn: vi.fn(async () => true),
      zoomOut: vi.fn(async () => true),
      zoomTo: vi.fn(async () => true),
      deleteElements: vi.fn(),
    }),
    useInternalNode: () => undefined,
    applyNodeChanges: (_changes: unknown[], nodes: unknown[]) => nodes,
    applyEdgeChanges: (_changes: unknown[], edges: unknown[]) => edges,
    Handle: () => null,
    BaseEdge: () => null,
    EdgeLabelRenderer: ({ children }: { children: JSX.Element }) => children,
    getBezierPath: () => ["", 0, 0],
    Controls: () => null,
    ControlButton: () => null,
    Background: () => null,
    ConnectionLineType: { Bezier: "default" },
    Position: { Top: "top", Bottom: "bottom", Left: "left", Right: "right" },
    BackgroundVariant: { Dots: "dots" },
  };
});

import catalog from "./fixtures/workflow-catalog.json";
import WorkflowBuilderPage from "@/features/workflows/components/builder/WorkflowBuilderPage";
import { VALIDATE_DEBOUNCE_MS } from "@/features/workflows/hooks/useWorkflowValidation";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";

// A ResizeObserver the test drives, and the canvas's box on screen.
const observers = new Set<{ callback: ResizeObserverCallback }>();
class FakeResizeObserver {
  callback: ResizeObserverCallback;
  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
  }
  observe() {
    observers.add(this);
  }
  unobserve() {}
  disconnect() {
    observers.delete(this);
  }
}
const canvasBox = { left: 280, top: 60, width: 900, height: 700 };
const resizeAll = () => {
  for (const observer of [...observers]) observer.callback([], observer as unknown as ResizeObserver);
};

function renderBuilder() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/workflows/new"]}>
        <TooltipProvider>
          <SidebarProvider defaultOpen={false}>
            <Routes>
              <Route
                path="/workflows/new"
                element={
                  <WorkflowBuilderPage
                    workflowId={null}
                    onSaved={() => {}}
                    onCreated={() => {}}
                    onOpenView={() => {}}
                    onOpenRun={() => {}}
                    onDeleted={() => {}}
                    onExit={() => {}}
                  />
                }
              />
            </Routes>
          </SidebarProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const node = (id: string) => document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`);
const settle = (ms = 500) => new Promise((resolve) => setTimeout(resolve, ms));

/** Add step (top-left): the step picker opens (after the picked step, if any). */
async function openPicker() {
  fireEvent.click(await screen.findByTestId("workflow-add-step"));
  return screen.findByTestId("workflow-step-picker");
}

/** A step from the picker, by click: added after the picked step and picked. */
async function addFromPicker(label: string) {
  const picker = await openPicker();
  // A suggested kind is listed twice (Suggested, its group): either adds it.
  fireEvent.click((await within(picker).findAllByRole("button", { name: `Add ${label}` }))[0]);
}

/**
 * A new workflow is an empty canvas: the user starts it with the trigger from
 * the step picker (it is picked and opened once added; the editor is shut again here,
 * and the first step's framing settles, before a test measures anything).
 */
async function addTrigger() {
  await addFromPicker("Manual trigger");
  await waitFor(() => expect(node("trigger")).not.toBeNull());
  await closeEditor();
  await settle();
}

const editorEl = () => screen.queryByTestId("workflow-step-wizard");

/** The step editor's ×. */
async function closeEditor() {
  const wizard = await screen.findByTestId("workflow-step-wizard");
  fireEvent.click(within(wizard).getByRole("button", { name: "Close the step editor" }));
  await waitFor(() => expect(editorEl()).toBeNull());
}

beforeEach(() => {
  vi.clearAllMocks();
  observers.clear();
  Object.assign(canvasBox, { left: 280, top: 60, width: 900, height: 700 });
  view.viewport = { x: 10, y: 20, zoom: 1 };
  view.nodeProps = [];
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const original = HTMLElement.prototype.getBoundingClientRect;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this.dataset.testid !== "workflow-canvas") return original.call(this);
    const { left, top, width, height } = canvasBox;
    return { left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON: () => ({}) } as DOMRect;
  });
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  api.getWorkflowCatalog.mockResolvedValue(catalog);
  document.cookie = "mx_csrf=tok";
  window.localStorage.clear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("workflow builder motion", () => {
  it("opens and closes the step editor without re-framing or moving the graph", async () => {
    renderBuilder();
    // The first render also loads the canvas module: over a second on a busy machine.
    await screen.findByTestId("react-flow", {}, { timeout: 10_000 });
    await addTrigger();
    view.fitView.mockClear();
    view.setViewport.mockClear();
    view.setCenter.mockClear();

    fireEvent.click(node("trigger")!);
    // Enter on the picked step opens its editor.
    fireEvent.keyDown(node("trigger")!, { key: "Enter" });
    await screen.findByTestId("workflow-step-wizard");
    await settle();
    await closeEditor();
    await settle();

    expect(view.fitView).not.toHaveBeenCalled();
    expect(view.setViewport).not.toHaveBeenCalled();
    expect(view.setCenter).not.toHaveBeenCalled();
  });

  it("types 20 characters in an editor field without moving the view or remounting the editor", async () => {
    renderBuilder();
    await screen.findByTestId("react-flow");
    await addTrigger();
    fireEvent.click(node("trigger")!);
    await addFromPicker("HTTP request");
    const drawer = await screen.findByTestId("workflow-step-wizard");
    const url = await within(drawer).findByLabelText(/^URL/);
    const body = within(drawer).getByRole("group", { name: "Setup" }).firstElementChild;
    await settle();
    view.fitView.mockClear();
    view.setViewport.mockClear();
    view.setCenter.mockClear();
    const before = view.nodeProps[view.nodeProps.length - 1];
    const trigger = before.find((entry) => entry.id === "trigger");

    // 20 keystrokes, a comma inside a placeholder among them; the canvas's
    // observer fires along (content changing size inside it) with no resize.
    const text = "https://x.io/{{a,b}}";
    expect(text).toHaveLength(20);
    for (let index = 1; index <= text.length; index += 1) {
      typeTemplate(url, text.slice(0, index));
      resizeAll();
    }
    // The server's verdict lands after its debounce: still nothing moves.
    await settle(VALIDATE_DEBOUNCE_MS + 200);
    resizeAll();

    expect(view.setViewport).not.toHaveBeenCalled();
    expect(view.setCenter).not.toHaveBeenCalled();
    expect(view.fitView).not.toHaveBeenCalled();
    // The same editor, the same content element, the same field: nothing remounted.
    expect(screen.getByTestId("workflow-step-wizard")).toBe(drawer);
    expect(within(drawer).getByRole("group", { name: "Setup" }).firstElementChild).toBe(body);
    expect(within(drawer).getByLabelText(/^URL/)).toBe(url);
    // A config edit shows on no card: the steps React Flow holds are the same objects.
    const after = view.nodeProps[view.nodeProps.length - 1];
    expect(after.find((entry) => entry.id === "trigger")).toBe(trigger);
  });

  it("puts a bad reference's issue under the field being typed in, not above the form", async () => {
    renderBuilder();
    await screen.findByTestId("react-flow");
    await addTrigger();
    fireEvent.click(node("trigger")!);
    await addFromPicker("HTTP request");
    const drawer = await screen.findByTestId("workflow-step-wizard");
    const url = await within(drawer).findByLabelText(/^URL/);
    typeTemplate(url, "https://x.io/{{input.a,b}}");
    const issues = await waitFor(() => {
      const list = document.getElementById(`${url.id}-issues`);
      expect(list).not.toBeNull();
      return list!;
    });
    expect(issues.textContent).toMatch(/undeclared input 'a,b'/);
  });

  it("picks an issue: its step is selected, centred, and its editor opens", async () => {
    renderBuilder();
    await screen.findByTestId("react-flow");
    await addTrigger();
    fireEvent.click(node("trigger")!);
    await addFromPicker("HTTP request");
    let drawer = await screen.findByTestId("workflow-step-wizard");
    typeTemplate(await within(drawer).findByLabelText(/^URL/), "https://x.io/{{input.a}}");
    await closeEditor();
    await settle();
    view.setCenter.mockClear();

    fireEvent.keyDown(await screen.findByRole("button", { name: /issues?: show them/ }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /undeclared input 'a'/ }));
    drawer = await screen.findByTestId("workflow-step-wizard");
    // Open at the step that holds the field (Setup), its dot red like the pill.
    expect(within(drawer).getByRole("button", { name: /^Step 1: Setup \(has an issue\)/ })).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(within(drawer).getByLabelText(/^URL/)).toBeInTheDocument();
    // Centred once, even though it was in view.
    await waitFor(() => expect(view.setCenter).toHaveBeenCalledTimes(1));
  });

  it("opens a tooltip on the canvas chrome with a step picked without moving the view", async () => {
    renderBuilder();
    await screen.findByTestId("react-flow");
    await addTrigger();
    fireEvent.click(node("trigger")!);
    await settle();
    view.fitView.mockClear();
    view.setViewport.mockClear();
    view.setCenter.mockClear();

    const add = screen.getByTestId("workflow-add-step");
    fireEvent.pointerMove(add);
    fireEvent.focus(add);
    expect(await screen.findByRole("tooltip")).toBeInTheDocument();
    resizeAll();
    fireEvent.blur(add);
    await settle(300);

    expect(view.setViewport).not.toHaveBeenCalled();
    expect(view.setCenter).not.toHaveBeenCalled();
    expect(view.fitView).not.toHaveBeenCalled();
  });

  it("opens and shuts the step picker over the canvas: the canvas keeps its size, the graph stays", async () => {
    renderBuilder();
    await screen.findByTestId("react-flow");
    const frame = screen.getByTestId("workflow-canvas-frame");
    await settle();
    view.fitView.mockClear();
    view.setViewport.mockClear();
    view.setCenter.mockClear();

    const picker = await openPicker();
    expect(frame.style.marginRight).toBe("");
    fireEvent.click(within(picker).getByRole("button", { name: "Close the steps" }));
    await waitFor(() => expect(screen.queryByTestId("workflow-step-picker")).toBeNull());
    await openPicker();
    resizeAll();
    await settle(300);

    expect(view.setViewport).not.toHaveBeenCalled();
    expect(view.setCenter).not.toHaveBeenCalled();
    expect(view.fitView).not.toHaveBeenCalled();
  });

  it("filters the step picker by its search", async () => {
    renderBuilder();
    const picker = await openPicker();
    expect(await within(picker).findByRole("button", { name: "Add Tool" })).toBeInTheDocument();
    const search = within(picker).getByRole("searchbox", { name: "Search steps" });
    fireEvent.change(search, { target: { value: "http" } });
    expect(await within(picker).findByRole("button", { name: "Add HTTP request" })).toBeInTheDocument();
    expect(within(picker).queryByRole("button", { name: "Add Tool" })).toBeNull();
    fireEvent.change(search, { target: { value: "" } });
    expect(await within(picker).findByRole("button", { name: "Add Tool" })).toBeInTheDocument();
  });

  it("keeps the graph still on a real canvas resize and ignores an observer call without one", async () => {
    renderBuilder();
    await screen.findByTestId("react-flow");
    // Past the first load's settling.
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + 60_000);
    view.fitView.mockClear();
    view.setViewport.mockClear();

    // The observer fires with the same box (content inside changed): nothing.
    resizeAll();
    // A sub-pixel wobble: nothing.
    Object.assign(canvasBox, { left: 280.3, width: 899.7 });
    resizeAll();
    expect(view.setViewport).not.toHaveBeenCalled();

    // The app sidebar folds: the canvas's edge moves 200px left as it widens.
    Object.assign(canvasBox, { left: 80, width: 1100 });
    resizeAll();
    expect(view.setViewport).toHaveBeenCalledTimes(1);
    expect(view.setViewport).toHaveBeenLastCalledWith({ x: 210, y: 20, zoom: 1 }, { duration: 0 });
    await settle(300);
    expect(view.fitView).not.toHaveBeenCalled();
  });

});
