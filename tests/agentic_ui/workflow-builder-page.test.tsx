// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { typeTemplate } from "./templateField";

/**
 * The workflow builder as a page (plan 38 step 3, plan 50 R5): a new workflow
 * starts empty (no name, no steps; the user adds the trigger from the step
 * picker, and the checks ask for both); a picker click adds a step after the
 * selected one (and connects them); the step editor edits its schema-generated
 * form. The draft saves itself on the server 1.5 s after the last edit: a new
 * workflow is created by its first save (and the URL moves to its edit route
 * without remounting or reloading), later saves send the draft's revision, a
 * 409 asks to reload. Publish makes it live; a publish 422 is placed in the
 * issues pill; Delete asks first (inside the page). React Flow is a light
 * stand-in that renders the shared node card.
 */

const api = vi.hoisted(() => ({
  getWorkflowCatalog: vi.fn(),
  validateWorkflow: vi.fn(async () => ({ ok: true, errors: [] })),
  createWorkflow: vi.fn(),
  saveWorkflowDraft: vi.fn(),
  publishWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(async () => undefined),
  getWorkflow: vi.fn(),
  listWorkflowPins: vi.fn(async () => []),
  listWorkflowRuns: vi.fn(async () => ({ items: [], nextCursor: null })),
  startWorkflowTestRun: vi.fn(),
  getProviderModels: vi.fn(async () => [
    { id: "openai", name: "OpenAI", models: [{ spec: "openai:gpt-6", name: "GPT-6", default: false }] },
    { id: "anthropic", name: "Anthropic", models: [{ spec: "anthropic:claude-sonnet-4-5", name: "Claude Sonnet", default: true }] },
  ]),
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
    onNodeClick,
  }: {
    onNodeClick?: (event: React.MouseEvent, node: MockNode) => void;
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
              onClick={(event) => {
                onSelectionChange?.({ nodes: [node], edges: [] });
                onNodeClick?.(event, node);
              }}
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
import { kindBlurb, kindMeta } from "@/shared/lib/workflowKinds";
import { SidebarProvider, useSidebar } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { Workflow, WorkflowSpec } from "@/shared/lib/types";
import { r5Fields } from "./workflowFixture";

/** A published workflow: live at `version`, its draft the live spec. */
const saved = (spec: WorkflowSpec, version: number, draftRev = 1): Workflow => ({
  id: "wf-9",
  name: spec.name,
  description: null,
  spec,
  latestVersionNo: version,
  ...r5Fields(version, { draft: spec, draftRev, unpublishedChanges: false }),
  createdAt: null,
  updatedAt: null,
});

/** A workflow just created: a draft, nothing live. */
const draftOnly = (spec: WorkflowSpec, origin: "user" | "template" = "user"): Workflow => ({
  id: "wf-9",
  name: spec.name,
  description: null,
  spec: null,
  latestVersionNo: 0,
  ...r5Fields(null, { draft: spec, draftRev: 1, unpublishedChanges: true, origin }),
  createdAt: null,
  updatedAt: null,
  schedule: null,
});

/** What the server holds, as the mocked autosave and publish leave it. */
const server = { draft: null as WorkflowSpec | null, rev: 1 };

const spies = { onSaved: vi.fn(), onDeleted: vi.fn(), onExit: vi.fn(), onOpenView: vi.fn(), onOpenRun: vi.fn() };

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
      onOpenRun={spies.onOpenRun}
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
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function SidebarState() {
  return <p data-testid="sidebar-state">{useSidebar().state}</p>;
}

/** The builder beside a probe of the sidebar's state; `leave()` unmounts the builder alone. */
function renderLeavable(sidebarOpen: boolean) {
  const tree = (builder: boolean) => (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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
    </QueryClientProvider>
  );
  const view = render(tree(true));
  return { leave: () => view.rerender(tree(false)) };
}

const canvas = () => screen.findByTestId("react-flow");
const wizardEl = () => screen.queryByTestId("workflow-step-wizard");
const settingsEl = () => screen.queryByTestId("workflow-settings-wizard");
const node = (id: string) =>
  document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`);

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  api.getWorkflowCatalog.mockResolvedValue(catalog);
  api.validateWorkflow.mockResolvedValue({ ok: true, errors: [] });
  server.draft = null;
  server.rev = 1;
  api.createWorkflow.mockImplementation(async (_user: string, spec: WorkflowSpec, origin: "user" | "template") => {
    server.draft = spec;
    return draftOnly(spec, origin);
  });
  api.saveWorkflowDraft.mockImplementation(async (_user: string, _id: string, spec: WorkflowSpec, rev: number) => {
    server.draft = spec;
    server.rev = rev + 1;
    return { draftRev: server.rev, updatedAt: null, issues: [] };
  });
  api.publishWorkflow.mockImplementation(async () => saved(server.draft!, 1, server.rev));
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

/** The step editor's ×, if it is open: the canvas and header are reachable again. */
async function shutEditor() {
  const wizard = wizardEl();
  if (!wizard) return;
  fireEvent.click(within(wizard).getByRole("button", { name: "Close the step editor" }));
  await waitFor(() => expect(wizardEl()).toBeNull());
}

/** Enter on a step's card: its editor opens. */
async function openStep(id: string) {
  fireEvent.keyDown(node(id)!, { key: "Enter" });
  return screen.findByTestId("workflow-step-wizard");
}

/** The user starts the workflow: the trigger from the step picker (picked once added; its editor shut again). */
async function addTrigger() {
  await addFromPicker("Manual trigger");
  await waitFor(() => expect(node("trigger")).not.toBeNull());
  await shutEditor();
}

/** The header's ⋯ menu, then one of its items. */
async function moreAction(name: RegExp) {
  fireEvent.keyDown(screen.getByRole("button", { name: "More actions" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name }));
}

/** The header's Publish (its name carries the reason while it is off). */
const publishButton = () => screen.getByRole("button", { name: /^Publish/ });
/** Long enough for the draft's 1.5 s autosave to go out. */
const AUTOSAVE_WAIT = { timeout: 4000 };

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
  it("creates the draft on the first change, autosaves it with its revision, and publishes it on the same builder", async () => {
    renderAt("/workflows/new");
    await buildFetchAfterTrigger();
    await shutEditor();
    // Nothing is live and nothing has been sent yet: the draft is unsaved work.
    expect(screen.getByTestId("workflow-save-status")).toHaveAttribute("data-state", "unsaved");
    // `input.x` is not declared: the issues pill says so at once, and Publish is off.
    fireEvent.keyDown(await screen.findByRole("button", { name: /issues?: show them/ }), { key: "Enter" });
    expect(await screen.findAllByText(/undeclared input 'x'/)).not.toHaveLength(0);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    expect(publishButton()).toBeDisabled();
    expect(publishButton()).toHaveAccessibleName(/Fix \d+ issues? to publish/);

    // The first autosave creates it, as a draft; the URL moves without a remount.
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalledTimes(1), AUTOSAVE_WAIT);
    expect(api.createWorkflow.mock.calls[0][2]).toBe("user");
    const sent = api.createWorkflow.mock.calls[0][1] as WorkflowSpec;
    expect(sent.nodes.map((n) => [n.id, n.kind])).toEqual([
      ["trigger", "trigger.manual"],
      ["fetch", "fetch"],
    ]);
    expect(sent.edges).toEqual([{ id: "e1", source: "trigger", target: "fetch", branch: null }]);
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/workflows/wf-9/edit"));
    expect(spies.onSaved).toHaveBeenCalled();
    expect(api.getWorkflow).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId("workflow-save-status")).toHaveAttribute("data-state", "saved"));
    // Never published: Test run runs the draft (plan 50 D2), there is no Run.
    expect(screen.getByRole("button", { name: "Test run" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: /^Run/ })).toBeNull();

    // The next edit saves the draft with the revision the create answered with.
    await openStep("fetch");
    typeTemplate(await screen.findByLabelText(/^URL/), "https://example.com/a");
    await shutEditor();
    await waitFor(() => expect(api.saveWorkflowDraft).toHaveBeenCalledTimes(1), AUTOSAVE_WAIT);
    expect(api.saveWorkflowDraft.mock.calls[0].slice(0, 2)).toEqual(["u1", "wf-9"]);
    expect((api.saveWorkflowDraft.mock.calls[0][2] as WorkflowSpec).nodes[1].config).toEqual({ url: "https://example.com/a" });
    expect(api.saveWorkflowDraft.mock.calls[0][3]).toBe(1);

    // Publish: the draft at its revision becomes version 1, live.
    await waitFor(() => expect(publishButton()).toBeEnabled());
    expect(publishButton()).toHaveAccessibleName("Publish");
    fireEvent.click(publishButton());
    await waitFor(() => expect(api.publishWorkflow).toHaveBeenCalledWith("u1", "wf-9", 2));
    // Live now: there is nothing new to publish (Test run still runs the draft).
    expect(await screen.findByRole("button", { name: "Test run" })).toBeEnabled();
    await waitFor(() => expect(publishButton()).toHaveAccessibleName(/^Publish v2: Nothing new to publish · live is version 1/));
    expect(publishButton()).toBeDisabled();
  }, 15_000);

  it("moves the pick to a step added after another, once (no bounce back to the old pick)", async () => {
    const reported = flowProbe.reported;
    renderAt("/workflows/new");
    await canvas();
    await addTrigger();
    fireEvent.click(node("trigger")!);
    reported.length = 0;
    await addFromPicker("HTTP request");
    await waitFor(() => expect(node("fetch")).not.toBeNull());
    await new Promise((resolve) => setTimeout(resolve, 300));
    // React Flow's stale "trigger" was never handed back: the pick went to the new step and stayed.
    expect(reported.filter((ids) => ids.join() === "trigger")).toEqual([]);
    expect(reported.at(-1)).toEqual(["fetch"]);
    // Added by click: its editor opens on it.
    expect(within(await screen.findByTestId("workflow-step-wizard")).getByText("HTTP request")).toBeInTheDocument();
  });

  it("places a publish 422's issues in the issues pill and stays put", async () => {
    api.publishWorkflow.mockRejectedValue(
      new ApiError("Fix these issues before publishing.", {
        status: 422,
        detailObject: {
          code: "publish_invalid",
          message: "Fix these issues before publishing.",
          errors: [
            { nodeId: "fetch", path: "nodes[1].config.url", message: "The URL is refused.", severity: "error" },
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
    await shutEditor();
    fireEvent.click(publishButton());
    await waitFor(() => expect(api.publishWorkflow).toHaveBeenCalled());
    expect(await screen.findAllByText("The URL is refused.")).not.toHaveLength(0);
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/workflows/wf-9/edit"));
    await shutEditor();
    expect(screen.getByRole("button", { name: "Test run" })).toBeEnabled();
  }, 15_000);

  it("refuses to publish with client errors and goes to the first one", async () => {
    renderAt("/workflows/new");
    await canvas();
    // Added with nothing picked: unconnected, and its URL is empty.
    await addFromPicker("HTTP request");
    await waitFor(() => expect(node("fetch")).not.toBeNull());
    await shutEditor();
    fireEvent.click(publishButton());
    await waitFor(() =>
      expect(within(node("fetch")!).getByTestId("workflow-node-issues-fetch")).toBeInTheDocument(),
    );
    expect(api.publishWorkflow).not.toHaveBeenCalled();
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

    // Test run (plan 50 R7): the draft runs as a test and its run opens.
    api.startWorkflowTestRun.mockResolvedValue("run-7");
    fireEvent.click(screen.getByRole("button", { name: "Test run" }));
    await waitFor(() => expect(spies.onOpenRun).toHaveBeenCalledWith("wf-9", "run-7"));
    expect(api.startWorkflowTestRun).toHaveBeenCalledWith("u1", "wf-9", { inputs: {} });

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

  it("opens a step's editor on one click or Enter (not after a drag, nor from its own buttons); closes it with × or Esc", async () => {
    renderAt("/workflows/new");
    await canvas();
    expect(wizardEl()).toBeNull();
    // Added by click: its editor opened. Close it: the step stays picked.
    await addFromPicker("Manual trigger");
    await screen.findByTestId("workflow-step-wizard");
    await shutEditor();

    // A press dragged away before it is let go moves the step: no editor.
    const canvasEl = screen.getByTestId("workflow-canvas");
    fireEvent.pointerDown(canvasEl, { clientX: 10, clientY: 10, pointerType: "mouse" });
    fireEvent.pointerMove(canvasEl, { clientX: 90, clientY: 60, pointerType: "mouse" });
    fireEvent.click(node("trigger")!, { clientX: 90, clientY: 60 });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(wizardEl()).toBeNull();
    // The card's own "+" opens the step picker, never the editor.
    fireEvent.pointerDown(canvasEl, { clientX: 0, clientY: 0, pointerType: "mouse" });
    fireEvent.click(within(node("trigger")!).getByRole("button", { name: "Add the next step" }));
    await screen.findByTestId("workflow-step-picker");
    expect(wizardEl()).toBeNull();

    // One still click opens it.
    fireEvent.pointerDown(canvasEl, { clientX: 0, clientY: 0, pointerType: "mouse" });
    fireEvent.click(node("trigger")!, { clientX: 0, clientY: 0 });
    const wizard = await screen.findByTestId("workflow-step-wizard");
    expect(within(wizard).getByRole("button", { name: /^Step 1: Starts/ })).toHaveAttribute("aria-current", "step");
    fireEvent.keyDown(within(wizard).getByLabelText("Step name"), { key: "Escape" });
    await waitFor(() => expect(wizardEl()).toBeNull());

    fireEvent.keyDown(node("trigger")!, { key: "Enter" });
    await screen.findByTestId("workflow-step-wizard");
  });

  it("moves between steps in workflow order with ‹ ›; Done on the last step shuts the editor", async () => {
    const spec: WorkflowSpec = {
      version: 1,
      name: "Chain",
      description: "",
      inputs: [],
      // Placed right to left: ‹ › follow the edges, not the canvas.
      nodes: [
        { id: "last", kind: "end", label: "Last", config: {}, position: { x: 0, y: 0 } },
        { id: "fetch", kind: "fetch", label: "Fetch it", config: { url: "https://x.io" }, position: { x: 200, y: 0 } },
        { id: "start", kind: "trigger.manual", label: "Go", config: {}, position: { x: 400, y: 0 } },
      ],
      edges: [
        { id: "e1", source: "start", target: "fetch", branch: null },
        { id: "e2", source: "fetch", target: "last", branch: null },
      ],
    };
    api.getWorkflow.mockResolvedValue(saved(spec, 1));
    renderAt("/workflows/wf-9/edit");
    await canvas();
    await waitFor(() => expect(node("start")).not.toBeNull());
    let wizard = await openStep("start");
    expect(within(wizard).getByLabelText("Step name")).toHaveValue("Go");
    const nextStep = () =>
      fireEvent.click(within(wizardEl()!).getByRole("button", { name: "Next step in the workflow" }));
    nextStep();
    await waitFor(() => expect(within(wizardEl()!).getByLabelText("Step name")).toHaveValue("Fetch it"));
    nextStep();
    await waitFor(() => expect(within(wizardEl()!).getByLabelText("Step name")).toHaveValue("Last"));
    // Round and round: past the last is the first; ‹ goes back.
    nextStep();
    await waitFor(() => expect(within(wizardEl()!).getByLabelText("Step name")).toHaveValue("Go"));
    fireEvent.click(within(wizardEl()!).getByRole("button", { name: "Previous step in the workflow" }));
    await waitFor(() => expect(within(wizardEl()!).getByLabelText("Step name")).toHaveValue("Last"));
    wizard = wizardEl()!;
    // On its last step, Done shuts it.
    fireEvent.click(within(wizard).getByRole("button", { name: /^Next$/ }));
    fireEvent.click(within(wizard).getByRole("button", { name: /Done/ }));
    await waitFor(() => expect(wizardEl()).toBeNull());
  });

  it("deletes any step, a trigger too, from its card; the inspector has no delete of its own", async () => {
    renderAt("/workflows/new");
    await canvas();
    await addTrigger();
    await addFromPicker("Manual trigger");
    await waitFor(() => expect(node("trigger_2")).not.toBeNull());
    expect(within(screen.getByTestId("workflow-step-wizard")).queryByRole("button", { name: /Delete/ })).toBeNull();
    await shutEditor();
    fireEvent.click(within(node("trigger_2")!).getByRole("button", { name: /^Delete / }));
    await waitFor(() => expect(node("trigger_2")).toBeNull());
    fireEvent.click(within(node("trigger")!).getByRole("button", { name: /^Delete / }));
    await waitFor(() => expect(node("trigger")).toBeNull());
  });

  it("saves an opened workflow's draft with its revision; another tab's save asks to reload, and Reload takes the newer draft", async () => {
    const spec: WorkflowSpec = {
      version: 1,
      name: "Nightly",
      description: "",
      inputs: [],
      nodes: [{ id: "start", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } }],
      edges: [],
    };
    api.getWorkflow.mockResolvedValueOnce(saved(spec, 3, 4));
    renderAt("/workflows/wf-9/edit");
    await canvas();
    // Opened untouched: saved, live at version 3.
    expect(screen.getByTestId("workflow-save-status")).toHaveAttribute("data-state", "saved");
    nameIt("Nightly digest");
    expect(screen.getByTestId("workflow-save-status")).toHaveAttribute("data-state", "unsaved");
    await waitFor(() => expect(api.saveWorkflowDraft).toHaveBeenCalledTimes(1), AUTOSAVE_WAIT);
    expect(api.saveWorkflowDraft.mock.calls[0][3]).toBe(4);
    expect((api.saveWorkflowDraft.mock.calls[0][2] as WorkflowSpec).name).toBe("Nightly digest");
    await waitFor(() => expect(screen.getByTestId("workflow-save-status")).toHaveAttribute("data-state", "saved"));
    // The draft differs from live: Publish offers the next version.
    expect(publishButton()).toHaveAccessibleName("Publish v4");

    // Another tab saved meanwhile: the next save is refused, the autosave stops and asks.
    api.saveWorkflowDraft.mockRejectedValueOnce(
      new ApiError("The draft changed.", {
        status: 409,
        detailObject: { code: "stale_draft", message: "The draft changed.", draftRev: 9 },
      }),
    );
    nameIt("Nightly digest 2");
    const dialog = await screen.findByRole("dialog", undefined, AUTOSAVE_WAIT);
    expect(dialog).toHaveTextContent("This workflow changed elsewhere");
    expect(screen.getByTestId("workflow-save-status")).toHaveAttribute("data-state", "conflict");
    api.getWorkflow.mockResolvedValueOnce(
      saved({ ...spec, name: "From the other tab" }, 3, 9),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Reload" }));
    await waitFor(() => expect(screen.getByLabelText("Workflow name")).toHaveValue("From the other tab"));
    // Saving again, from the newer revision.
    nameIt("Mine again");
    await waitFor(() => expect(api.saveWorkflowDraft).toHaveBeenCalledTimes(3), AUTOSAVE_WAIT);
    expect(api.saveWorkflowDraft.mock.calls[2][3]).toBe(9);
  }, 15_000);

  it("creates nothing for an untouched new workflow; edits still unsent go out on leaving", async () => {
    const first = renderAt("/workflows/new");
    await canvas();
    await new Promise((resolve) => setTimeout(resolve, 1800));
    expect(api.createWorkflow).not.toHaveBeenCalled();
    expect(screen.queryByTestId("workflow-save-status")).toBeNull();
    first.unmount();

    const spec: WorkflowSpec = {
      version: 1,
      name: "Nightly",
      description: "",
      inputs: [],
      nodes: [{ id: "start", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } }],
      edges: [],
    };
    api.getWorkflow.mockResolvedValueOnce(saved(spec, 3, 4));
    const second = renderAt("/workflows/wf-9/edit");
    await canvas();
    nameIt("Renamed then left");
    second.unmount();
    await waitFor(() => expect(api.saveWorkflowDraft).toHaveBeenCalledTimes(1));
    expect((api.saveWorkflowDraft.mock.calls[0][2] as WorkflowSpec).name).toBe("Renamed then left");
  }, 15_000);

  it("leaves nothing of a shut editor in the canvas frame, which clips", async () => {
    renderAt("/workflows/new");
    await canvas();
    const frame = screen.getByTestId("workflow-canvas-frame");
    // Clipped, and no scroll container: nothing inside can scroll it sideways.
    expect(frame.className).toMatch(/\boverflow-clip\b/);
    await moreAction(/Settings/);
    const wizard = await screen.findByTestId("workflow-settings-wizard");
    fireEvent.click(within(wizard).getByRole("button", { name: "Close the settings" }));
    await waitFor(() => expect(settingsEl()).toBeNull());
    expect(within(frame).queryByRole("dialog", { hidden: true })).toBeNull();
    expect(within(frame).queryByRole("button", { name: "Close the settings", hidden: true })).toBeNull();
  });

  it("opens the workflow's settings from the ⋯ menu as a wizard, and a step's editor in its place", async () => {
    renderAt("/workflows/new");
    await canvas();
    expect(settingsEl()).toBeNull();
    await moreAction(/Settings/);
    const settings = await screen.findByTestId("workflow-settings-wizard");
    expect(within(settings).getByText("Workflow settings")).toBeInTheDocument();
    for (const [n, label] of [[1, "General"], [2, "Notifications"], [3, "Inputs"], [4, "Variables"]] as const) {
      expect(within(settings).getByRole("button", { name: new RegExp(`^Step ${n}: ${label}`) })).toBeInTheDocument();
    }
    // Notify me is shown, not stored yet.
    fireEvent.click(within(settings).getByRole("button", { name: /^Step 2: Notifications/ }));
    expect(within(settings).getByRole("switch", { name: "Notify me" })).toBeDisabled();

    await addFromPicker("Manual trigger");
    await waitFor(() => expect(settingsEl()).toBeNull());
    expect(await screen.findByTestId("workflow-step-wizard")).toBeInTheDocument();

    // Settings again (the step editor shut): the settings open in its place.
    await shutEditor();
    await moreAction(/Settings/);
    await waitFor(() => expect(settingsEl()).not.toBeNull());
    expect(wizardEl()).toBeNull();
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
    await shutEditor();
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
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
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
                      onOpenRun={spies.onOpenRun}
                      onDeleted={spies.onDeleted}
                      onExit={spies.onExit}
                    />
                  }
                />
              </Routes>
            </SidebarProvider>
          </TooltipProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    );

  it("opens the builder on the template's steps with the draft banner; Publish creates it as a template's draft first", async () => {
    const template = findWorkflowTemplate("watch")!;
    // This template starts on a schedule: the catalogue with the schedule trigger.
    api.getWorkflowCatalog.mockResolvedValue([...catalog, scheduleKind]);
    renderSeeded(workflowTemplateSpec(template, "Europe/Athens"));
    await canvas();
    for (const step of template.spec.nodes) {
      await waitFor(() => expect(node(step.id)).not.toBeNull());
    }
    expect(screen.getByLabelText("Workflow name")).toHaveValue("Watch a page for changes");
    expect(screen.getByTestId("workflow-draft-banner")).toHaveTextContent(
      "Draft from a template · review it; nothing runs until you publish.",
    );
    fireEvent.click(publishButton());
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalledTimes(1));
    expect(api.createWorkflow.mock.calls[0][2]).toBe("template");
    const sent = api.createWorkflow.mock.calls[0][1] as WorkflowSpec;
    expect(sent.nodes.map((n) => [n.id, n.kind])).toEqual(template.spec.nodes.map((n) => [n.id, n.kind]));
    expect(sent.edges).toEqual(template.spec.edges);
    await waitFor(() => expect(api.publishWorkflow).toHaveBeenCalledWith("u1", "wf-9", 1));
    await waitFor(() => expect(screen.queryByTestId("workflow-draft-banner")).toBeNull());
  });

  it("starts a template's LLM steps on the user's default model", async () => {
    // This template starts on a schedule: the catalogue with the schedule trigger.
    api.getWorkflowCatalog.mockResolvedValue([...catalog, scheduleKind]);
    renderSeeded(workflowTemplateSpec(findWorkflowTemplate("watch")!, null));
    await canvas();
    fireEvent.click(publishButton());
    await waitFor(() => expect(api.createWorkflow).toHaveBeenCalledTimes(1));
    const sent = api.createWorkflow.mock.calls[0][1] as WorkflowSpec;
    const llm = sent.nodes.filter((n) => n.kind === "llm");
    expect(llm.length).toBeGreaterThan(0);
    expect(llm.map((n) => n.config.model)).toEqual(llm.map(() => "anthropic:claude-sonnet-4-5"));
  });

  it("leaves what only the user can say to the checks (a tool to pick)", async () => {
    renderSeeded(workflowTemplateSpec(findWorkflowTemplate("post")!, null));
    await canvas();
    await waitFor(() => expect(publishButton()).toBeEnabled());
    fireEvent.click(publishButton());
    await waitFor(() => expect(screen.getAllByText(/Pick a tool\./).length).toBeGreaterThan(0));
    expect(api.publishWorkflow).not.toHaveBeenCalled();
  });
});
