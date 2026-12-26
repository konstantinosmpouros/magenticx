// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useNavigate, useParams } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { typeTemplate } from "./templateField";

/**
 * The schedule trigger in the UI (plan 38, step 4): the inspector's schedule
 * editor round-trips each kind to the node's config (engine field names) and
 * back; the "Starts" switch turns the start node into the other trigger kind
 * in place (id and connections kept) and the card's subtitle follows; issues
 * show on the field, the card and in the Issues menu; the draft saves the
 * schedule node and Publish makes it live (the schedule synced only then); and the workflow row (Automations) / view header pause and resume.
 */

const api = vi.hoisted(() => ({
  getProviderModels: vi.fn(async () => []),
  getWorkflowCatalog: vi.fn(),
  validateWorkflow: vi.fn(async () => ({ ok: true, errors: [] })),
  createWorkflow: vi.fn(),
  saveWorkflowDraft: vi.fn(),
  publishWorkflow: vi.fn(),
  deleteWorkflow: vi.fn(async () => undefined),
  getWorkflow: vi.fn(),
}));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

vi.mock("@xyflow/react", () => {
  type MockNode = { id: string; type: string; data: unknown; ariaLabel?: string };
  const ReactFlow = ({
    nodes,
    nodeTypes,
    onSelectionChange,
  }: {
    nodes: MockNode[];
    nodeTypes: Record<
      string,
      (props: { id: string; data: unknown; selected?: boolean }) => JSX.Element
    >;
    onSelectionChange?: (selection: { nodes: MockNode[]; edges: unknown[] }) => void;
  }) => (
    <div data-testid="react-flow">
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
          >
            <NodeView id={node.id} data={node.data} />
          </div>
        );
      })}
    </div>
  );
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

import catalogJson from "./fixtures/workflow-catalog.json";
import scheduleKindJson from "./fixtures/workflow-catalog-schedule.json";
import WorkflowBuilderPage from "@/features/workflows/components/builder/WorkflowBuilderPage";
import { ScheduleTriggerEditor } from "@/features/workflows/components/builder/builder_parts/ScheduleTriggerEditor";
import { WorkflowHeader } from "@/features/workflows/components/workflow_view_parts/WorkflowHeader";
import { WorkflowRow } from "@/features/automations/components/automations_parts/WorkflowRow";
import { workflowEditPath } from "@/features/workflows/lib/routes";
import { defaultScheduleConfig } from "@/features/workflows/lib/builder/schedule";
import { browserTimezone, toLocalInput } from "@/shared/lib/schedule";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type {
  Workflow,
  WorkflowNodeKindInfo,
  WorkflowSchedule,
  WorkflowSpec,
} from "@/shared/lib/types";
import { r5Fields } from "./workflowFixture";

const catalog = [
  ...(catalogJson as unknown as WorkflowNodeKindInfo[]),
  scheduleKindJson as unknown as WorkflowNodeKindInfo,
];

beforeEach(() => {
  vi.clearAllMocks();
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null });
  api.getWorkflowCatalog.mockResolvedValue(catalog);
  api.validateWorkflow.mockResolvedValue({ ok: true, errors: [] });
  document.cookie = "mx_csrf=tok";
  window.localStorage.clear();
});

// ---------------------------------------------------------------- the editor

/**
 * The editor over a config it owns, as the inspector holds it: every write is
 * recorded and rendered back in, so the next interaction sees it.
 */
function renderEditor(initial: Record<string, unknown>) {
  const writes: Record<string, unknown>[] = [];
  let view: ReturnType<typeof render> | null = null;
  const ui = (config: Record<string, unknown>) => (
    <ScheduleTriggerEditor
      nodeId="trigger"
      config={config}
      issues={[]}
      onChange={(next) => {
        writes.push(next);
        view?.rerender(ui(next));
      }}
    />
  );
  view = render(ui(initial));
  return writes;
}

const last = (writes: Record<string, unknown>[]) => writes[writes.length - 1];
const radio = (name: string) => screen.getByRole("radio", { name });

describe("schedule editor ↔ node config", () => {
  it("round-trips a one-off moment through the date-time picker", () => {
    // "Now" fixed before the moment (Date only), so the calendar's `min` leaves its days open.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 10, 20, 12, 0));
    try {
      const runAt = "2026-12-01T09:30:00Z";
      const writes = renderEditor({
        ...defaultScheduleConfig(),
        schedule_kind: "one_off",
        schedule_spec: { run_at: runAt },
      });
      expect(radio("Once")).toHaveAttribute("aria-checked", "true");
      const [day, time] = toLocalInput(new Date(runAt)).split("T");
      // The "Run at" label points at the date half; the time half is named after it.
      const date = screen.getByLabelText("Run at");
      expect(date).toHaveAccessibleName("Run at, date");
      expect(date).toHaveTextContent(new Date(`${day}T00:00`).toLocaleDateString("en-US", { day: "numeric", month: "short" }));
      expect(screen.getByRole("button", { name: "Run at, time" })).toHaveTextContent(time);

      fireEvent.click(date);
      fireEvent.click(document.querySelector<HTMLButtonElement>('[data-day="2026-12-02"] button')!);
      fireEvent.click(screen.getByRole("button", { name: "Run at, time" }));
      fireEvent.change(screen.getByLabelText("Type a time"), { target: { value: "07:15" } });
      fireEvent.keyDown(screen.getByLabelText("Type a time"), { key: "Enter" });
      expect(last(writes)).toMatchObject({
        schedule_kind: "one_off",
        schedule_spec: { run_at: new Date("2026-12-02T07:15").toISOString() },
      });
      expect(screen.getByTestId("schedule-preview")).toHaveTextContent(/^Once on /);
    } finally {
      vi.useRealTimers();
    }
  });

  it("round-trips an interval through amount + unit", () => {
    const writes = renderEditor(defaultScheduleConfig());
    expect(radio("Every…")).toHaveAttribute("aria-checked", "true");
    const amount = screen.getByLabelText("Interval amount") as HTMLInputElement;
    expect(amount.value).toBe("1");
    expect(radio("Days")).toHaveAttribute("aria-checked", "true");
    expect(screen.getByTestId("schedule-preview")).toHaveTextContent("Every day");
    fireEvent.change(amount, { target: { value: "6" } });
    fireEvent.click(radio("Hours"));
    expect(last(writes)).toMatchObject({
      schedule_kind: "interval",
      schedule_spec: { interval_seconds: 21600 },
    });
    expect(screen.getByTestId("schedule-preview")).toHaveTextContent("Every 6 hours");
    // Typed as-is: 90 minutes stays 90 minutes, not "1.5 hours".
    fireEvent.click(radio("Minutes"));
    fireEvent.change(amount, { target: { value: "90" } });
    expect(last(writes)).toMatchObject({ schedule_spec: { interval_seconds: 5400 } });
    expect(amount.value).toBe("90");
    expect(radio("Minutes")).toHaveAttribute("aria-checked", "true");
  });

  it("round-trips a cron expression, its presets and its timezone", () => {
    const initial = {
      ...defaultScheduleConfig(),
      schedule_kind: "cron",
      schedule_spec: { cron_expr: "0 9 * * 1-5" },
      timezone: "Europe/Athens",
    };
    const writes = renderEditor(initial);
    expect(radio("Cron")).toHaveAttribute("aria-checked", "true");
    const expr = screen.getByLabelText(/^Cron expression/) as HTMLInputElement;
    expect(expr.value).toBe("0 9 * * 1-5");
    expect(screen.getByRole("button", { name: "Weekdays at 09:00" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("combobox", { name: "Timezone" })).toHaveTextContent("Europe/Athens");
    expect(screen.getByTestId("schedule-preview")).toHaveTextContent(/Every weekday at 09:00/);
    expect(within(screen.getByTestId("schedule-preview")).getAllByRole("listitem")).toHaveLength(3);

    fireEvent.click(screen.getByRole("button", { name: "Daily at 08:00" }));
    expect(last(writes)).toMatchObject({
      schedule_spec: { cron_expr: "0 8 * * *" },
      timezone: "Europe/Athens",
    });
    fireEvent.click(screen.getByRole("button", { name: "Hourly" }));
    expect(last(writes)).toMatchObject({ schedule_spec: { cron_expr: "0 * * * *" } });
    fireEvent.change(expr, { target: { value: "*/30 * * * *" } });
    expect(last(writes)).toEqual({ ...initial, schedule_spec: { cron_expr: "*/30 * * * *" } });
  });

  it("switches kind keeping exactly one spec field, and restores what each kind was", () => {
    const writes = renderEditor({
      ...defaultScheduleConfig(),
      schedule_spec: { interval_seconds: 3600 },
    });
    fireEvent.click(radio("Once"));
    expect(last(writes)).toMatchObject({ schedule_kind: "one_off", timezone: null });
    expect(Object.keys(last(writes).schedule_spec as object)).toEqual(["run_at"]);
    fireEvent.click(radio("Cron"));
    expect(last(writes)).toMatchObject({
      schedule_kind: "cron",
      schedule_spec: { cron_expr: "0 8 * * *" },
      timezone: browserTimezone(),
    });
    fireEvent.click(radio("Every…"));
    expect(last(writes)).toMatchObject({
      schedule_kind: "interval",
      schedule_spec: { interval_seconds: 3600 },
      timezone: null,
    });
  });

  it("has no inputs of its own, drops an older spec's on the first change, and turns off", () => {
    const writes = renderEditor({ ...defaultScheduleConfig(), inputs: { topic: "news" } });
    expect(screen.queryByText("Inputs for scheduled runs")).toBeNull();
    fireEvent.click(screen.getByRole("switch", { name: "Enabled" }));
    expect(last(writes)).toMatchObject({ enabled: false });
    expect("inputs" in last(writes)).toBe(false);
    expect(screen.getByTestId("schedule-preview")).toHaveTextContent(/won.t fire/);
  });
});

// ---------------------------------------------------------------- the builder

const saved = (
  spec: WorkflowSpec,
  version: number,
  schedule: WorkflowSchedule | null = null,
): Workflow => ({
  id: "wf-9",
  name: spec.name,
  description: null,
  spec,
  latestVersionNo: version,
  ...r5Fields(version),
  createdAt: null,
  updatedAt: null,
  schedule,
});

function Route_() {
  const { workflowId } = useParams();
  const navigate = useNavigate();
  return (
    <WorkflowBuilderPage
      workflowId={workflowId ?? null}
      onSaved={vi.fn()}
      onCreated={(id) => navigate(workflowEditPath(id), { replace: true })}
      onOpenView={vi.fn()}
      onOpenRun={vi.fn()}
      onDeleted={vi.fn()}
      onExit={vi.fn()}
    />
  );
}

const renderBuilder = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/workflows/new"]}>
        <TooltipProvider>
          <SidebarProvider defaultOpen>
            <Routes>
              <Route path="/workflows/new" element={<Route_ />} />
              <Route path="/workflows/:workflowId/edit" element={<Route_ />} />
            </Routes>
          </SidebarProvider>
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );

const node = (id: string) =>
  document.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`);

describe("the builder's schedule trigger", () => {
  it("starts from the Schedule step, shows issues, publishes with it, and flags a second trigger", async () => {
    // What the server holds: the draft as last saved (created by the first autosave).
    let sentDraft: WorkflowSpec | null = null;
    api.createWorkflow.mockImplementation(async (_user: string, spec: WorkflowSpec) => {
      sentDraft = spec;
      return { ...saved(spec, 0), spec: null, latestVersionNo: 0, liveVersionNo: null, draft: spec, draftRev: 1 };
    });
    api.saveWorkflowDraft.mockImplementation(async (_u: string, _id: string, spec: WorkflowSpec, rev: number) => {
      sentDraft = spec;
      return { draftRev: rev + 1, updatedAt: null, issues: [] };
    });
    api.publishWorkflow.mockImplementation(async () =>
      saved(sentDraft!, 1, {
        status: "active",
        kind: "interval",
        spec: { interval_seconds: 600 },
        timezone: null,
        nextRunAt: "2030-01-01T08:00:00Z",
        lastRunAt: null,
        lastRunStatus: null,
      }),
    );
    renderBuilder();
    await screen.findByTestId("react-flow");
    // A new workflow is empty: the user picks how it starts from the step picker.
    await addFromPicker("Schedule");
    await waitFor(() => expect(node("trigger")).not.toBeNull());
    fireEvent.change(screen.getByLabelText("Workflow name"), { target: { value: "Nightly" } });
    await addFromPicker("HTTP request");
    await waitFor(() => expect(node("fetch")).not.toBeNull());
    typeTemplate(await screen.findByLabelText(/^URL/), "https://example.com/a");

    // Back on the trigger (Enter opens its editor): Starts, then its Schedule step.
    fireEvent.click(node("trigger")!);
    fireEvent.keyDown(node("trigger")!, { key: "Enter" });
    const wizard = await screen.findByTestId("workflow-step-wizard");
    expect(within(wizard).getByRole("radio", { name: /Schedule/ })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(within(wizard).getByRole("button", { name: /^Step 2: Schedule/ }));
    // Visible once the panel's fade-in ends.
    const editor = await screen.findByTestId("schedule-trigger-editor");
    await waitFor(() => expect(editor).toBeVisible());
    expect(
      within(node("trigger")!).getByTestId("workflow-node-subtitle-trigger"),
    ).toHaveTextContent("Every day");

    // Too short: the field, the card's badge and the Issues menu say so.
    fireEvent.click(screen.getByRole("radio", { name: "Minutes" }));
    fireEvent.change(screen.getByLabelText("Interval amount"), { target: { value: "2" } });
    expect(await screen.findAllByText("The shortest interval is 5 minutes.")).not.toHaveLength(0);
    expect(within(node("trigger")!).getByTestId("workflow-node-issues-trigger")).toHaveTextContent(
      "1",
    );
    // The Issues menu lists it; picking it opens the editor at the Schedule step, its dot red.
    await shutEditor();
    fireEvent.keyDown(screen.getByRole("button", { name: /issues?: show them/ }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: /The shortest interval is 5 minutes/ }));
    const again = await screen.findByTestId("workflow-step-wizard");
    expect(within(again).getByRole("button", { name: /^Step 2: Schedule \(has an issue\)/ })).toHaveAttribute(
      "aria-current",
      "step",
    );
    fireEvent.change(within(again).getByLabelText("Interval amount"), { target: { value: "10" } });
    await waitFor(() =>
      expect(screen.queryByText("The shortest interval is 5 minutes.")).toBeNull(),
    );
    await shutEditor();

    // A draft is never scheduled: the card shows no next run until Publish.
    fireEvent.click(screen.getByRole("button", { name: /^Publish/ }));
    await waitFor(() => expect(api.publishWorkflow).toHaveBeenCalledTimes(1));
    const sent = sentDraft as unknown as WorkflowSpec;
    expect(sent.nodes[0]).toMatchObject({
      id: "trigger",
      kind: "trigger.schedule",
      config: {
        schedule_kind: "interval",
        schedule_spec: { interval_seconds: 600 },
        timezone: null,
        enabled: true,
      },
    });
    expect(sent.edges).toEqual([{ id: "e1", source: "trigger", target: "fetch", branch: null }]);
    // Publish's answer carries the synced schedule: the card shows its next run.
    await waitFor(() =>
      expect(
        within(node("trigger")!).getByTestId("workflow-node-subtitle-trigger"),
      ).toHaveTextContent(/^Every 10 minutes · next /),
    );

    // A second trigger is not refused by the step picker: it is added, and
    // the checks flag it (a workflow has exactly one).
    await addFromPicker("Manual trigger");
    await waitFor(() => expect(node("trigger_2")).not.toBeNull());
    await shutEditor();
    fireEvent.keyDown(screen.getByRole("button", { name: /issues?: show them/ }), { key: "Enter" });
    expect(await screen.findAllByText("A workflow has exactly one trigger.")).not.toHaveLength(0);
  });
});

/** The step editor's ×: the canvas and header are reachable again. */
async function shutEditor() {
  const wizard = screen.queryByTestId("workflow-step-wizard");
  if (!wizard) return;
  fireEvent.click(within(wizard).getByRole("button", { name: "Close the step editor" }));
  await waitFor(() => expect(screen.queryByTestId("workflow-step-wizard")).toBeNull());
}

/** Add step (over the canvas), then a kind from the step picker (a suggested one is listed twice). */
async function addFromPicker(label: string) {
  fireEvent.click(await screen.findByTestId("workflow-add-step"));
  const picker = await screen.findByTestId("workflow-step-picker");
  fireEvent.click((await within(picker).findAllByRole("button", { name: `Add ${label}` }))[0]);
}

// ---------------------------------------------------------------- pause / resume

const schedule = (patch: Partial<WorkflowSchedule> = {}): WorkflowSchedule => ({
  status: "active",
  kind: "cron",
  spec: { cron_expr: "0 9 * * 1-5" },
  timezone: "UTC",
  nextRunAt: "2026-11-04T10:30:00Z",
  lastRunAt: "2026-11-04T09:00:00Z",
  lastRunStatus: "succeeded",
  ...patch,
});

const workflow = (patch: Partial<Workflow> = {}): Workflow => ({
  id: "wf-1",
  name: "Digest",
  description: null,
  spec: null,
  latestVersionNo: 2,
  ...r5Fields(2),
  createdAt: null,
  updatedAt: null,
  schedule: schedule(),
  ...patch,
});

describe("pause / resume on the workflow row and the view header", () => {
  const now = new Date("2026-11-04T10:00:00Z");

  it("the row shows the last run's outcome and the schedule, and pauses / resumes from its menu", async () => {
    const onSetSchedulePaused = vi.fn(async () => undefined);
    const row = (wf: Workflow) => (
      <TooltipProvider>
        <ul>
          <WorkflowRow
            item={{ kind: "workflow", workflow: wf }}
            now={now}
            index={0}
            reduceMotion
            onOpen={vi.fn()}
            onEdit={vi.fn()}
            onRunNow={vi.fn(async () => undefined)}
            onDelete={vi.fn()}
            onSetSchedulePaused={onSetSchedulePaused}
          />
        </ul>
      </TooltipProvider>
    );
    const openMenu = async () => {
      fireEvent.keyDown(screen.getByRole("button", { name: "More for Digest" }), { key: "Enter" });
      return screen.findByRole("menu");
    };
    const view = render(row(workflow()));
    // One chip: the last scheduled run's outcome. The schedule is in the meta line.
    expect(screen.getByText("Succeeded")).toBeInTheDocument();
    const meta = screen.getByTestId("workflow-meta-line");
    expect(meta).toHaveTextContent("Every weekday at 09:00");
    expect(meta).toHaveTextContent("Next in 30 min");
    expect(meta).toHaveTextContent("Last run 1 h ago");
    expect(meta).toHaveTextContent("v2");
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Pause schedule" }));
    await waitFor(() => expect(onSetSchedulePaused).toHaveBeenCalledWith("wf-1", true));

    view.rerender(row(workflow({ schedule: schedule({ status: "paused" }) })));
    expect(screen.getByTestId("workflow-meta-line")).toHaveTextContent("Every weekday at 09:00, paused");
    fireEvent.click(within(await openMenu()).getByRole("menuitem", { name: "Resume schedule" }));
    await waitFor(() => expect(onSetSchedulePaused).toHaveBeenCalledWith("wf-1", false));

    // Never fired yet: "Not run"; finished, or run by hand: nothing to pause.
    view.rerender(row(workflow({ schedule: schedule({ lastRunAt: null, lastRunStatus: null }) })));
    expect(screen.getByText("Not run")).toBeInTheDocument();
    view.rerender(row(workflow({ schedule: schedule({ status: "finished" }) })));
    expect(within(await openMenu()).queryByRole("menuitem", { name: /schedule$/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    view.rerender(row(workflow({ schedule: null })));
    expect(screen.queryByText(/Succeeded|Not run/)).toBeNull();
    expect(within(await openMenu()).queryByRole("menuitem", { name: /schedule$/ })).toBeNull();
  });

  it("the view header shows the schedule line and pauses / resumes", () => {
    const onSetSchedulePaused = vi.fn();
    const header = (value: WorkflowSchedule | null) => (
      <TooltipProvider>
        <SidebarProvider>
          <WorkflowHeader
            name="Digest"
            description={null}
            onRun={vi.fn()}
            schedule={value}
            now={now.getTime()}
            onSetSchedulePaused={onSetSchedulePaused}
          />
        </SidebarProvider>
      </TooltipProvider>
    );
    const view = render(header(schedule({ lastRunStatus: "failed" })));
    const line = screen.getByTestId("workflow-header-schedule");
    expect(line).toHaveTextContent("Every weekday at 09:00");
    expect(line).toHaveTextContent(/Next in 30 min/);
    expect(line).toHaveTextContent("Last scheduled run 1 h ago · failed");
    fireEvent.click(within(line).getByRole("button", { name: "Pause schedule" }));
    expect(onSetSchedulePaused).toHaveBeenCalledWith(true);
    view.rerender(header(schedule({ status: "paused" })));
    expect(screen.getByTestId("workflow-header-schedule")).toHaveTextContent(
      "Paused — no upcoming runs",
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume schedule" }));
    expect(onSetSchedulePaused).toHaveBeenCalledWith(false);
    view.rerender(header(null));
    expect(screen.queryByTestId("workflow-header-schedule")).toBeNull();
  });
});
