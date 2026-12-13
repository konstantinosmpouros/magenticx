// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { typeTemplate } from "./templateField";

/**
 * The workflow builder as a page (plan 38, step 3): a new workflow starts
 * empty (no name, no steps; the user adds the trigger from the step picker,
 * and the checks ask for both); a picker click adds a step after the selected
 * one (and connects them); the inspector edits its schema-generated form; Create runs
 * the server's validate, creates, and moves to the edit route without
 * remounting or reloading; a later Save reports the new version; a 422 is
 * placed in the issues pill; Delete asks first (inside the page). React Flow
 * is a light stand-in that renders the shared node card.
 */

const api = vi.hoisted(() => ({
  getWorkflowCatalog: vi.fn(),
  validateWorkflow: vi.fn(async () => ({ ok: true, errors: [] })),
  createWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(async () => undefined),
  getWorkflow: vi.fn(),
}));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

/** Every selection the React Flow stand-in reported, in order (the real one's SelectionListener). */
const flowProbe = vi.hoisted(() => ({ reported: [] as string[][] }));

vi.mock("@xyflow/react", async () => {
  // Typed by hand: a type import of a bare module does not resolve from tests/.
  const { useEffect } = (await vi.importActual("react")) as {
    useEffect: (effect: () => void, deps: unknown[]) => void;
  };
  type MockNode = {
    id: string;
    type: string;
    data: unknown;
    ariaLabel?: string;
    selected?: boolean;
  };
  const reported = flowProbe.reported;
  const ReactFlow = ({
    nodes,
    nodeTypes,
    onSelectionChange,
    onPaneContextMenu,
    onNodeContextMenu,
  }: {
    onPaneContextMenu?: (event: React.MouseEvent) => void;
    onNodeContextMenu?: (event: React.MouseEvent, node: MockNode) => void;
    nodes: MockNode[];
    nodeTypes: Record<
      string,
      (props: { id: string; data: unknown; selected?: boolean }) => JSX.Element
    >;
    onSelectionChange?: (selection: { nodes: MockNode[]; edges: unknown[] }) => void;
  }) => {
    // As React Flow's SelectionListener: report the nodes it holds as
    // selected whenever they change *or the handler changes identity*. Its
    // copy of the nodes is a render behind a pick the builder makes itself.
    const picked = nodes.filter((node) => node.selected);
    const pickedKey = picked.map((node) => node.id).join(",");
    useEffect(() => {
      reported.push(picked.map((node) => node.id));
      onSelectionChange?.({ nodes: picked, edges: [] });
      // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [pickedKey, onSelectionChange]);
    return (
      <div data-testid="react-flow" onContextMenu={(event) => onPaneContextMenu?.(event)}>
        {nodes.map((node) => {
          const NodeView = nodeTypes[node.type];
          return (
            <div
              key={node.id}
              className={`react-flow__node react-flow__node-${node.type}`}
              data-id={node.id}
              tabIndex={0}
              role="group"
              aria-label={node.ariaLabel}
              onClick={() => onSelectionChange?.({ nodes: [node], edges: [] })}
              onContextMenu={(event) => onNodeContextMenu?.(event, node)}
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
      fitView: async () => true,
      deleteElements: vi.fn(),
      screenToFlowPosition: (point: { x: number; y: number }) => point,
      getViewport: () => ({ x: 0, y: 0, zoom: 1 }),
      setCenter: vi.fn(),
      setViewport: vi.fn(),
      zoomIn: vi.fn(),
      zoomOut: vi.fn(),
      zoomTo: vi.fn(),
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
import scheduleKind from "./fixtures/workflow-catalog-schedule.json";
import WorkflowBuilderPage from "@/features/workflows/components/builder/WorkflowBuilderPage";
import { workflowEditPath, workflowPath } from "@/features/workflows/lib/routes";
import { findWorkflowTemplate, workflowTemplateSpec } from "@/features/workflows/lib/starterTemplates";
import { ApiError } from "@/shared/lib/http";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { kindBlurb, kindMeta } from "@/features/workflows/lib/kinds";
import { SidebarProvider, useSidebar } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { Workflow, WorkflowSpec } from "@/shared/lib/types";

const saved = (spec: WorkflowSpec, version: number): Workflow => ({
  id: "wf-9",
  name: spec.name,
  description: null,
  spec,
  latestVersionNo: version,
  createdAt: null,
  updatedAt: null,
});

const spies = { onSaved: vi.fn(), onDeleted: vi.fn(), onExit: vi.fn(), onOpenView: vi.fn() };

/** The route view, minus the shell: params in, navigation out. */
function Route_() {
  const { workflowId } = useParams();
  const navigate = useNavigate();
  return (
    <WorkflowBuilderPage
      workflowId={workflowId ?? null}
      onSaved={spies.onSaved}
      onCreated={(id) => navigate(workflowEditPath(id), { replace: true })}
      onOpenView={spies.onOpenView}
      onDeleted={spies.onDeleted}
      onExit={spies.onExit}
    />
  );
}

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

function renderAt(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <TooltipProvider>
        <SidebarProvider defaultOpen>
          <Routes>
            <Route path="/workflows/new" element={<Route_ />} />
            <Route path="/workflows/:workflowId/edit" element={<Route_ />} />
          </Routes>
          <Where />
        </SidebarProvider>
      </TooltipProvider>
    </MemoryRouter>,
  );
}

function SidebarState() {
  return <p data-testid="sidebar-state">{useSidebar().state}</p>;
}

/** The builder beside a probe of the sidebar's state; `leave()` unmounts the builder alone. */
function renderLeavable(sidebarOpen: boolean) {
  const tree = (builder: boolean) => (
    <MemoryRouter initialEntries={["/workflows/new"]}>
      <TooltipProvider>
        <SidebarProvider defaultOpen={sidebarOpen}>
          <Routes>
            <Route path="/workflows/new" element={builder ? <Route_ /> : <p>left</p>} />
          </Routes>
          <SidebarState />
        </SidebarProvider>
      </TooltipProvider>
    </MemoryRouter>
  );
  const view = render(tree(true));
  return { leave: () => view.rerender(tree(false)) };
}

const canvas = () => screen.findByTestId("react-flow");
const drawerEl = () => screen.queryByTestId("workflow-inspector-drawer");
const node = (id: string) =>
  document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  api.getWorkflowCatalog.mockResolvedValue(catalog);
  api.validateWorkflow.mockResolvedValue({ ok: true, errors: [] });
  document.cookie = "mx_csrf=tok";
  window.localStorage.clear();
});

/** Add step (over the canvas): the step picker opens, after the picked step if any. */
async function openPicker() {
  fireEvent.click(await screen.findByTestId("workflow-add-step"));
  return screen.findByTestId("workflow-step-picker");
}

/** A step from the picker, by click: after the picked step (connected) and picked. */
async function addFromPicker(label: string) {
  const picker = await openPicker();
  // A suggested kind is listed twice (Suggested, its group): either adds it.
  fireEvent.click((await within(picker).findAllByRole("button", { name: `Add ${label}` }))[0]);
}

/** The user starts the workflow: the trigger from the step picker (picked once added). */
async function addTrigger() {
  await addFromPicker("Manual trigger");
  await waitFor(() => expect(node("trigger")).not.toBeNull());
}

/** The header's ⋯ menu, then one of its items. */
async function moreAction(name: RegExp) {
  fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name }));
}

const nameIt = (name: string) =>
  fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: name } });

async function buildFetchAfterTrigger() {
  await canvas();
  await addTrigger();
  nameIt("Poller");
  // Pick the trigger, then add a step: it goes after it, connected.
  fireEvent.click(node("trigger")!);
  await addFromPicker("HTTP request");
  await waitFor(() => expect(node("fetch")).not.toBeNull());
  const url = await screen.findByLabelText(/^URL/);
  typeTemplate(url, "https://example.com/{{input.x}}");
}

describe("workflow builder page", () => {
  it("creates a workflow, then saves new versions on the same builder", async () => {
    let created: WorkflowSpec | null = null;
    api.createWorkflow.mockImplementation(async (_user: string, spec: WorkflowSpec) => {
      created = spec;
      return saved(spec, 1);
    });
    renderAt("/workflows/new");
    await buildFetchAfterTrigger();
    // `input.x` is not declared: the issues pill says so at once.
    fireEvent.keyDown(screen.getByRole("button", { name: /issue/ }), { key: "Enter" });
    expect(await screen.findAllByText(/undeclared input 'x'/)).not.toHaveLength(0);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    typeTemplate(await screen.findByLabelText(/^URL/), "https://example.com/a");

    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalledTimes(1));
    expect(api.validateWorkflow).toHaveBeenCalled();
    const sent = created as unknown as WorkflowSpec;
    expect(sent.nodes.map((n) => [n.id, n.kind])).toEqual([
      ["trigger", "trigger.manual"],
      ["fetch", "fetch"],
    ]);
    expect(sent.nodes[1].config).toEqual({ url: "https://example.com/a" });
    expect(sent.edges).toEqual([{ id: "e1", source: "trigger", target: "fetch", branch: null }]);
    await waitFor(() =>
      expect(screen.getByTestId("where").textContent).toBe("/workflows/wf-9/edit"),
    );
    expect(spies.onSaved).toHaveBeenCalled();
    // Same builder: nothing reloaded, the step still there, Save (not Create) now.
    expect(api.getWorkflow).not.toHaveBeenCalled();
    expect(node("fetch")).not.toBeNull();
    expect(await screen.findByRole("button", { name: "Save" })).toBeInTheDocument();

    api.updateWorkflow.mockImplementation(async (_user: string, _id: string, spec: WorkflowSpec) =>
      saved(spec, 2),
    );
    fireEvent.change(screen.getByLabelText("Label"), { target: { value: "Poll" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateWorkflow).toHaveBeenCalledTimes(1));
    expect(api.updateWorkflow.mock.calls[0][1]).toBe("wf-9");
    expect((api.updateWorkflow.mock.calls[0][2] as WorkflowSpec).nodes[1].label).toBe("Poll");
    expect(screen.queryByText("v2")).toBeNull();
  });

  it("moves the pick to a step added after another, once (no bounce back to the old pick)", async () => {
    const reported = flowProbe.reported;
    renderAt("/workflows/new");
    await canvas();
    await addTrigger();
    fireEvent.click(node("trigger")!);
    await screen.findByTestId("workflow-inspector-drawer");
    reported.length = 0;
    await addFromPicker("HTTP request");
    await waitFor(() => expect(node("fetch")).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 300));
    // React Flow's stale "trigger" was never handed back: the pick went to the new step and stayed.
    expect(reported.filter((ids) => ids.join() === "trigger")).toEqual([]);
    expect(reported.at(-1)).toEqual(["fetch"]);
    expect(
      within(screen.getByTestId("workflow-inspector-drawer")).getByRole("heading", {
        name: "fetch",
      }),
    ).toBeInTheDocument();
  });

  it("places a 422's issues in the issues pill and stays put", async () => {
    api.createWorkflow.mockRejectedValue(
      new ApiError("The workflow is invalid.", {
        status: 422,
        detailObject: {
          message: "The workflow is invalid.",
          errors: [
            { nodeId: "fetch", path: "nodes[1].config.url", message: "The URL is refused." },
          ],
        },
      }),
    );
    renderAt("/workflows/new");
    await canvas();
    await addTrigger();
    nameIt("Poller");
    fireEvent.click(node("trigger")!);
    await addFromPicker("HTTP request");
    typeTemplate(await screen.findByLabelText(/^URL/), "https://example.com");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalled());
    expect(await screen.findAllByText("The URL is refused.")).not.toHaveLength(0);
    expect(screen.getByTestId("where").textContent).toBe("/workflows/new");
    expect(screen.getByRole("button", { name: "Create" })).toBeInTheDocument();
  });

  it("refuses to save with client errors and goes to the first one", async () => {
    renderAt("/workflows/new");
    await canvas();
    // Added with nothing picked: unconnected, and its URL is empty.
    await addFromPicker("HTTP request");
    await waitFor(() => expect(node("fetch")).not.toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() =>
      expect(within(node("fetch")!).getByTestId("workflow-node-issues-fetch")).toBeInTheDocument(),
    );
    expect(api.createWorkflow).not.toHaveBeenCalled();
    expect(api.validateWorkflow.mock.calls.length).toBeLessThanOrEqual(1);
  });

  it("opens a saved workflow for editing and deletes it after a confirm in the page", async () => {
    const spec: WorkflowSpec = {
      version: 1,
      name: "Nightly",
      description: "",
      inputs: [],
      nodes: [
        { id: "start", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } },
      ],
      edges: [],
    };
    api.getWorkflow.mockResolvedValue(saved(spec, 3));
    renderAt("/workflows/wf-9/edit");
    await canvas();
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Nightly");
    expect(screen.queryByText("v3")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "Run" }));
    expect(spies.onOpenView).toHaveBeenCalledWith("wf-9");

    fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /Delete workflow/ }));
    const dialog = await screen.findByRole("dialog");
    expect(api.deleteWorkflow).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete workflow" }));
    await waitFor(() => expect(api.deleteWorkflow).toHaveBeenCalledWith("u1", "wf-9"));
    await waitFor(() => expect(spies.onDeleted).toHaveBeenCalled());
  });

  it("adds a step from a card's + after it, connected, with the picker saying after what", async () => {
    renderAt("/workflows/new");
    await canvas();
    await addTrigger();
    fireEvent.click(within(node("trigger")!).getByRole("button", { name: "Add the next step" }));
    const picker = await screen.findByTestId("workflow-step-picker");
    expect(picker).toHaveTextContent(/After Manual trigger/);
    // Suggestions for what usually follows a trigger come first.
    expect(within(picker).getByText("Suggested")).toBeInTheDocument();
    fireEvent.click(within(picker).getAllByRole("button", { name: "Add HTTP request" })[0]);
    await waitFor(() => expect(node("fetch")).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId("workflow-step-picker")).toBeNull());
    // Wired now: the trigger's handle has no + any more.
    expect(within(node("trigger")!).queryByRole("button", { name: "Add the next step" })).toBeNull();
  });

  it("opens the inspector as a drawer on a pick, and closes it with × or Esc", async () => {
    renderAt("/workflows/new");
    await canvas();
    // Nothing picked: no drawer at all (nothing of it left at the canvas's edge).
    expect(drawerEl()).toBeNull();
    await addTrigger();

    fireEvent.click(node("trigger")!);
    const drawer = await screen.findByTestId("workflow-inspector-drawer");
    expect(drawer).toHaveAttribute("data-state", "open");
    expect(within(drawer).getByText("Edit the step")).toBeInTheDocument();
    fireEvent.click(within(drawer).getByRole("button", { name: "Close the inspector" }));
    await waitFor(() => expect(drawerEl()).toBeNull());

    fireEvent.click(node("trigger")!);
    const again = await screen.findByTestId("workflow-inspector-drawer");
    fireEvent.keyDown(within(again).getByRole("button", { name: "Close the inspector" }), {
      key: "Escape",
    });
    await waitFor(() => expect(drawerEl()).toBeNull());
  });

  it("deletes any step, a trigger too, from its card; the inspector has no delete of its own", async () => {
    renderAt("/workflows/new");
    await canvas();
    await addTrigger();
    await addFromPicker("Manual trigger");
    await waitFor(() => expect(node("trigger_2")).not.toBeNull());
    expect(within(screen.getByTestId("workflow-inspector-drawer")).queryByRole("button", { name: /Delete step/ })).toBeNull();
    fireEvent.click(within(node("trigger_2")!).getByRole("button", { name: /^Delete / }));
    await waitFor(() => expect(node("trigger_2")).toBeNull());
    fireEvent.click(within(node("trigger")!).getByRole("button", { name: /^Delete / }));
    await waitFor(() => expect(node("trigger")).toBeNull());
  });

  it("autosaves unsaved edits and offers them back; Restore puts them on the canvas", async () => {
    const key = "workflow-draft:u1:new";
    const first = renderAt("/workflows/new");
    await canvas();
    await addTrigger();
    nameIt("Half done");
    await waitFor(() => expect(window.localStorage.getItem(key)).not.toBeNull(), { timeout: 2000 });
    first.unmount();

    renderAt("/workflows/new");
    await canvas();
    const banner = await screen.findByTestId("workflow-restore-banner");
    expect(banner).toHaveTextContent(/Restore unsaved changes from/);
    // Nothing on the canvas until the user says so.
    expect(node("trigger")).toBeNull();
    fireEvent.click(within(banner).getByRole("button", { name: "Restore" }));
    await waitFor(() => expect(node("trigger")).not.toBeNull());
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Half done");
    await waitFor(() => expect(screen.queryByTestId("workflow-restore-banner")).toBeNull());
    // Restored is unsaved work: still a draft, and Undo goes back to the empty start.
    expect(screen.getByText("Unsaved changes")).toBeInTheDocument();
  });

  it("Discard forgets the stored draft; a save clears it; an untouched workflow stores nothing", async () => {
    const key = "workflow-draft:u1:new";
    window.localStorage.setItem(
      key,
      JSON.stringify({
        savedAt: Date.now(),
        spec: { version: 1, name: "Old", description: "", inputs: [], state: [], nodes: [], edges: [] },
      }),
    );
    const first = renderAt("/workflows/new");
    await canvas();
    fireEvent.click(within(await screen.findByTestId("workflow-restore-banner")).getByRole("button", { name: "Discard" }));
    expect(window.localStorage.getItem(key)).toBeNull();
    // Opened and left untouched: nothing written.
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(window.localStorage.getItem(key)).toBeNull();
    first.unmount();

    api.createWorkflow.mockImplementation(async (_user: string, spec: WorkflowSpec) => saved(spec, 1));
    renderAt("/workflows/new");
    await buildFetchAfterTrigger();
    typeTemplate(await screen.findByLabelText(/^URL/), "https://example.com/a");
    await waitFor(() => expect(window.localStorage.getItem(key)).not.toBeNull(), { timeout: 2000 });
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(window.localStorage.getItem(key)).toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(window.localStorage.getItem("workflow-draft:u1:wf-9")).toBeNull();
  });

  it("leaves nothing of a shut drawer in the canvas frame, which clips", async () => {
    renderAt("/workflows/new");
    await canvas();
    const frame = screen.getByTestId("workflow-canvas-frame");
    // Clipped, and no scroll container: nothing inside can scroll it sideways.
    expect(frame.className).toMatch(/\boverflow-clip\b/);
    await moreAction(/Settings/);
    const drawer = await screen.findByTestId("workflow-inspector-drawer");
    fireEvent.click(within(drawer).getByRole("button", { name: "Close the inspector" }));
    await waitFor(() => expect(drawerEl()).toBeNull());
    // No region, no close button, no inspector left behind (hidden or not).
    expect(within(frame).queryByRole("region", { name: "Inspector", hidden: true })).toBeNull();
    expect(
      within(frame).queryByRole("button", { name: "Close the inspector", hidden: true }),
    ).toBeNull();
    expect(within(frame).queryByLabelText("Edit the selection")).toBeNull();
  });

  it("opens the workflow's settings from the ⋯ menu; a pick takes the drawer over", async () => {
    renderAt("/workflows/new");
    await canvas();
    expect(drawerEl()).toBeNull();
    await moreAction(/Settings/);
    const drawer = await screen.findByTestId("workflow-inspector-drawer");
    expect(within(drawer).getByText("Workflow settings")).toBeInTheDocument();

    await addTrigger();
    fireEvent.click(node("trigger")!);
    await waitFor(() => expect(within(drawerEl()!).getByText("Edit the step")).toBeInTheDocument());

    // Settings again: the pick is dropped, the settings show.
    await moreAction(/Settings/);
    await waitFor(() =>
      expect(within(drawerEl()!).getByText("Workflow settings")).toBeInTheDocument(),
    );
  });

  it("shows each kind in the step picker with its accent tile, label and description", async () => {
    renderAt("/workflows/new");
    await canvas();
    // Shut by default: nothing of it over the canvas.
    expect(screen.queryByTestId("workflow-step-picker")).toBeNull();
    let picker = await openPicker();
    const fetch = await within(picker).findByRole("button", { name: "Add HTTP request" });
    const info = catalog.find((entry) => entry.kind === "fetch")!;
    expect(within(fetch).getByText(info.label)).toBeInTheDocument();
    // The row shows the short blurb; the catalogue's full description is the tooltip's.
    expect(within(fetch).getByText(kindBlurb(info.kind, info.description))).toBeInTheDocument();
    // The kind's tile carries its family and accent from `kindMeta`.
    const tile = fetch.querySelector<HTMLElement>("[data-kind-category]")!;
    const meta = kindMeta("fetch");
    expect(tile.dataset.kindCategory).toBe(meta.category);
    expect(tile.style.getPropertyValue("--wf-accent")).toBe(meta.accent);
    // Grouped under headings, in the picker's order.
    expect(within(picker).getByRole("heading", { name: "Start" })).toBeInTheDocument();
    // A new workflow is an empty canvas that says to start with a trigger;
    // the trigger is a step like any other (no lock), added from the picker.
    expect(screen.getByTestId("workflow-canvas-empty")).toHaveTextContent("Start with a trigger");
    const trigger = within(picker).getByRole("button", { name: "Add Manual trigger" });
    expect(trigger).not.toHaveAttribute("aria-disabled");
    fireEvent.click(trigger);
    expect(document.querySelectorAll(".react-flow__node")).toHaveLength(1);
    expect(screen.queryByTestId("workflow-canvas-empty")).toBeNull();
    // The search narrows the list; a miss says so and offers to clear.
    picker = await openPicker();
    fireEvent.change(within(picker).getByRole("searchbox", { name: "Search steps" }), {
      target: { value: "zzz-none" },
    });
    expect(within(picker).getByText(/No step matches/)).toBeInTheDocument();
    fireEvent.click(within(picker).getAllByRole("button", { name: "Clear the search" })[0]);
    expect(within(picker).getAllByRole("button", { name: "Add HTTP request" })[0]).toBeInTheDocument();
  });

  it("opens the step picker from Add step, N and the empty canvas; × shuts it", async () => {
    renderAt("/workflows/new");
    await canvas();
    expect(screen.queryByTestId("workflow-step-picker")).toBeNull();
    const picker = await openPicker();
    expect(within(picker).getByRole("searchbox", { name: "Search steps" })).toBeInTheDocument();
    fireEvent.click(within(picker).getByRole("button", { name: "Close the steps" }));
    await waitFor(() => expect(screen.queryByTestId("workflow-step-picker")).toBeNull());
    // N opens it (not while typing).
    fireEvent.keyDown(document.body, { key: "n" });
    expect(await screen.findByTestId("workflow-step-picker")).toBeInTheDocument();
    fireEvent.click(within(screen.getByTestId("workflow-step-picker")).getByRole("button", { name: "Close the steps" }));
    await waitFor(() => expect(screen.queryByTestId("workflow-step-picker")).toBeNull());
    // The empty canvas's hint opens it too.
    fireEvent.click(within(screen.getByTestId("workflow-canvas-empty")).getByRole("button", { name: /Add a step/ }));
    expect(await screen.findByTestId("workflow-step-picker")).toBeInTheDocument();
  });

  it("has no Tidy up button; a right-click on the canvas offers the graph's actions", async () => {
    renderAt("/workflows/new");
    await canvas();
    expect(screen.queryByRole("button", { name: "Tidy up" })).toBeNull();
    await addTrigger();

    // On a step: open, duplicate, delete.
    fireEvent.contextMenu(node("trigger")!);
    let menu = await screen.findByTestId("workflow-canvas-menu");
    expect(within(menu).getByRole("menuitem", { name: /Open/ })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Delete/ })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Duplicate/ }));
    await waitFor(() => expect(node("trigger_2")).not.toBeNull());
    await waitFor(() => expect(screen.queryByTestId("workflow-canvas-menu")).toBeNull());

    // On the empty canvas: Tidy up, fit, select all, undo, clear.
    fireEvent.contextMenu(screen.getByTestId("react-flow"));
    menu = await screen.findByTestId("workflow-canvas-menu");
    expect(within(menu).getByRole("menuitem", { name: /Tidy up/ })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Fit to view/ })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: /Select all/ })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Clear canvas/ }));
    // Asked first.
    const dialog = await screen.findByRole("dialog");
    expect(node("trigger")).not.toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear canvas" }));
    await waitFor(() => expect(document.querySelectorAll(".react-flow__node")).toHaveLength(0));

    // And Undo (from the menu) brings it back.
    fireEvent.contextMenu(screen.getByTestId("react-flow"));
    menu = await screen.findByTestId("workflow-canvas-menu");
    fireEvent.click(within(menu).getByRole("menuitem", { name: /Undo/ }));
    await waitFor(() => expect(node("trigger")).not.toBeNull());
    expect(node("trigger_2")).not.toBeNull();
  });

  it("on a phone, shows Settings once (in the bottom bar), not in the top bar too", async () => {
    const width = window.innerWidth;
    const matchMedia = window.matchMedia;
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 500 });
    // `useIsMobile` reads the media query, so a phone needs it to match too.
    window.matchMedia = ((query: string) => {
      const max = /max-width:\s*(\d+)px/.exec(query);
      if (!max) return matchMedia.call(window, query);
      return {
        matches: 500 <= Number(max[1]),
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      };
    }) as typeof window.matchMedia;
    try {
      renderAt("/workflows/new");
      await canvas();
      await waitFor(() => expect(screen.getAllByRole("button", { name: "Settings" })).toHaveLength(1));
      expect(screen.getByRole("button", { name: "Add step" })).toBeInTheDocument();
    } finally {
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
      window.matchMedia = matchMedia;
    }
  });

  it("collapses the app sidebar while the builder is open and restores it on leave", async () => {
    const page = renderLeavable(true);
    await canvas();
    expect(screen.getByTestId("sidebar-state").textContent).toBe("collapsed");
    page.leave();
    await waitFor(() => expect(screen.getByTestId("sidebar-state").textContent).toBe("expanded"));
  });

  it("leaves a sidebar the user had collapsed collapsed", async () => {
    const page = renderLeavable(false);
    await canvas();
    expect(screen.getByTestId("sidebar-state").textContent).toBe("collapsed");
    page.leave();
    await waitFor(() => expect(screen.getByTestId("sidebar-state").textContent).toBe("collapsed"));
  });

  it("links: edit and view routes", () => {
    expect(workflowEditPath("wf-9")).toBe("/workflows/wf-9/edit");
    expect(workflowPath("wf-9")).toBe("/workflows/wf-9");
  });
});

describe("a new workflow seeded from a starter template (plan 50 R1)", () => {
  const renderSeeded = (seedSpec: WorkflowSpec) =>
    render(
      <MemoryRouter initialEntries={["/workflows/new"]}>
        <TooltipProvider>
          <SidebarProvider defaultOpen>
            <Routes>
              <Route
                path="/workflows/new"
                element={
                  <WorkflowBuilderPage
                    workflowId={null}
                    seedSpec={seedSpec}
                    onSaved={spies.onSaved}
                    onCreated={vi.fn()}
                    onOpenView={spies.onOpenView}
                    onDeleted={spies.onDeleted}
                    onExit={spies.onExit}
                  />
                }
              />
            </Routes>
          </SidebarProvider>
        </TooltipProvider>
      </MemoryRouter>,
    );

  it("opens the builder on the template's steps and creates it as seeded", async () => {
    const template = findWorkflowTemplate("watch")!;
    let created: WorkflowSpec | null = null;
    api.createWorkflow.mockImplementation(async (_user: string, spec: WorkflowSpec) => {
      created = spec;
      return saved(spec, 1);
    });
    // This template starts on a schedule: the catalogue with the schedule trigger.
    api.getWorkflowCatalog.mockResolvedValue([...catalog, scheduleKind]);
    renderSeeded(workflowTemplateSpec(template, "Europe/Athens"));
    await canvas();
    for (const step of template.spec.nodes) {
      await waitFor(() => expect(node(step.id)).not.toBeNull());
    }
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Watch a page for changes");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalledTimes(1));
    const sent = created as unknown as WorkflowSpec;
    expect(sent.nodes.map((n) => [n.id, n.kind])).toEqual(
      template.spec.nodes.map((n) => [n.id, n.kind]),
    );
    expect(sent.edges).toEqual(template.spec.edges);
  });

  it("leaves what only the user can say to the checks (a tool to pick)", async () => {
    renderSeeded(workflowTemplateSpec(findWorkflowTemplate("post")!, null));
    await canvas();
    fireEvent.click(await screen.findByRole("button", { name: "Create" }));
    await waitFor(() => expect(screen.getAllByText(/Pick a tool\./).length).toBeGreaterThan(0));
    expect(api.createWorkflow).not.toHaveBeenCalled();
  });
});
