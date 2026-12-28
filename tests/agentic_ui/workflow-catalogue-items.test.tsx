// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";

import r9CatalogJson from "./fixtures/workflow-catalog-r9.json";

const api = vi.hoisted(() => ({ listWorkflows: vi.fn() }));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

import { SchemaForm } from "@/features/workflows/components/builder/builder_parts/SchemaForm";
import { ScheduleTriggerEditor } from "@/features/workflows/components/builder/builder_parts/ScheduleTriggerEditor";
import { WorkflowTriggerEditor } from "@/features/workflows/components/builder/builder_parts/WorkflowTriggerEditor";
import { TriggerStarts } from "@/features/workflows/components/builder/builder_parts/step_wizard_parts/TriggerStarts";
import { resetWorkflowList } from "@/features/workflows/hooks/useWorkflowList";
import { agentGroups, hasUpstreamApproval } from "@/features/workflows/lib/builder/agentStep";
import { wt } from "@/features/workflows/lib/i18n";
import { defaultScheduleConfig, readScheduleConfig, scheduleConfigProblems } from "@/features/workflows/lib/builder/schedule";
import { configProblems, defaultConfig } from "@/features/workflows/lib/builder/schemaForm";
import { groupTools, mcpServerLabel, serverStatusText } from "@/features/workflows/lib/builder/toolArgs";
import { kindFields, placeServerIssues } from "@/features/workflows/lib/builder/validate";
import { stepWizardSteps, wizardStepOfIssue } from "@/features/workflows/lib/builder/wizardSteps";
import {
  afterSourceIdOfRun,
  pickableWorkflows,
  workflowTriggerProblems,
  workflowTriggerSubtitle,
} from "@/features/workflows/lib/builder/workflowTrigger";
import { formatTrigger } from "@/features/workflows/lib/format";
import { reduceRunEvents } from "@/features/workflows/lib/runReducer";
import { WorkflowCatalogSchema, WorkflowListSchema, WorkflowToolCatalogSchema } from "@/shared/lib/schemas";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { Agent, WorkflowNodeKindInfo, WorkflowRunEvent, WorkflowSpec } from "@/shared/lib/types";

/**
 * Plan 50 R9, the UI of the catalogue items: the agent step's setup (its
 * agent picked from the workspace's agents, its approval mode by the chat's
 * names), the tool picker over the owner's MCP servers (grouped, each
 * server's outcome), "After a workflow" (Starts offers it, its Workflow step
 * writes the engine's config), a schedule's "If a run was missed", and an
 * agent step's own events folded under the step in the run view.
 */

const catalog = WorkflowCatalogSchema.parse(r9CatalogJson) as WorkflowNodeKindInfo[];
const info = (kind: string) => catalog.find((entry) => entry.kind === kind)!;

/** A stand-in glyph (the tests can't import lucide directly). */
const Bot = (() => null) as unknown as Agent["icon"];

const AGENTS: Agent[] = [
  { id: "research", name: "Research", description: "Finds things out", icon: Bot, isActive: true, kind: "platform" },
  { id: "c-support", name: "Support triage", description: "Sorts tickets", icon: Bot, isActive: true, kind: "custom" },
  { id: "old", name: "Retired", description: "", icon: Bot, isActive: false, kind: "custom" },
];

const WORKFLOWS = WorkflowListSchema.parse([
  { id: "wf-self", name: "Daily digest", liveVersionNo: 2 },
  { id: "wf-repo", name: "Weekly repo health", liveVersionNo: 4 },
  { id: "wf-draft", name: "Backfill", liveVersionNo: null },
]);

beforeEach(() => {
  resetWorkflowList();
  api.listWorkflows.mockReset();
  api.listWorkflows.mockResolvedValue(WORKFLOWS);
  useWorkspaceStore.setState({ userId: "u1", pendingDeletion: null, agents: AGENTS });
});

afterEach(() => {
  resetWorkflowList();
});

/** A form over a config it owns: every write recorded and rendered back in. */
function renderForm(kind: string, initial: Record<string, unknown>, spec?: WorkflowSpec) {
  const writes: Record<string, unknown>[] = [];
  let config = initial;
  const ui = () => (
    <TooltipProvider>
      <SchemaForm
        nodeId="ask"
        fields={kindFields(info(kind)).filter((field) => field.key !== "context")}
        config={config}
        onChange={(next) => {
          config = next;
          writes.push(next);
          view.rerender(ui());
        }}
        issues={[]}
        paths={[]}
        barePaths={[]}
        spec={spec}
        rows
      />
    </TooltipProvider>
  );
  const view = render(ui());
  return writes;
}

const last = (writes: Record<string, unknown>[]) => writes[writes.length - 1];

describe("the agent step's setup", () => {
  it("reads agent_id as an agent picked from a list, required, and starts without one", () => {
    const fields = kindFields(info("agent"));
    expect(fields.find((field) => field.key === "agent_id")?.widget).toBe("agent");
    const config = defaultConfig(info("agent").configSchema);
    expect(config.agent_id).toBeUndefined();
    expect(configProblems(fields, config).map((problem) => problem.message)).toContain("Pick an agent.");
    expect(configProblems(fields, { ...config, agent_id: "c-support", prompt: "Sort them" })).toEqual([]);
  });

  it("groups the user's agents before the platform's, leaving inactive ones out", () => {
    expect(agentGroups(AGENTS).map((group) => [wt(group.label), group.agents.map((agent) => agent.id)])).toEqual([
      ["Your agents", ["c-support"]],
      ["Platform agents", ["research"]],
    ]);
  });

  it("picks an agent, keeps the prompt templated and shows the approval mode's rule", async () => {
    const writes = renderForm("agent", { prompt: "", approval_mode: "ask_changes" });
    const picker = screen.getByRole("button", { name: /^Agent/ });
    expect(picker).toHaveTextContent("Pick an agent");
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: /Support triage/ }));
    expect(last(writes)).toMatchObject({ agent_id: "c-support" });
    expect(picker).toHaveTextContent("Support triage");
    expect(picker).toHaveTextContent("Your agent");
    expect(screen.getByTestId("agent-approval-hint")).toHaveTextContent("Asks before edits, code and connectors");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("warns when the agent may change things unasked and no Approval step comes before it", () => {
    const spec = (withApproval: boolean): WorkflowSpec => ({
      version: 1,
      name: "W",
      description: "",
      inputs: [],
      nodes: [
        { id: "start", kind: "trigger.manual", label: null, config: {}, position: { x: 0, y: 0 } },
        ...(withApproval ? [{ id: "ok", kind: "approval", label: null, config: {}, position: { x: 1, y: 0 } }] : []),
        { id: "ask", kind: "agent", label: null, config: {}, position: { x: 2, y: 0 } },
      ],
      edges: withApproval
        ? [
            { id: "e1", source: "start", target: "ok", branch: null },
            { id: "e2", source: "ok", target: "ask", branch: "approved" },
          ]
        : [{ id: "e1", source: "start", target: "ask", branch: null }],
    });
    expect(hasUpstreamApproval(spec(true), "ask")).toBe(true);
    expect(hasUpstreamApproval(spec(false), "ask")).toBe(false);
    renderForm("agent", { agent_id: "research", prompt: "x", approval_mode: "autopilot" }, spec(false));
    expect(screen.getByRole("note")).toHaveTextContent("add an Approval step before it");
  });
});

describe("the tool picker over the owner's MCP servers", () => {
  const TOOLS = WorkflowToolCatalogSchema.parse({
    mcpAvailable: true,
    tools: [
      { source: "mcp", name: "notion__search", server: "notion", description: "Search pages", inputSchema: {}, category: "read" },
      { source: "native", name: "search_past_conversations", description: "Search chats", inputSchema: {} },
      { source: "mcp", name: "github__create_issue", server: "github", description: "Open an issue", inputSchema: {}, category: "change" },
    ],
    servers: [
      { id: "github", status: "ok" },
      { id: "r-crm", status: "timeout" },
      { id: "notion", status: "ok" },
    ],
  });

  it("groups Built-in first, then each server in the list's order, a server that timed out empty", () => {
    const groups = groupTools(TOOLS.tools, "", TOOLS.servers);
    expect(groups.map((group) => [group.label, group.server, group.status, group.tools.map((tool) => tool.name)])).toEqual([
      ["Built-in", null, null, ["search_past_conversations"]],
      ["github", "github", "ok", ["github__create_issue"]],
      ["crm", "r-crm", "timeout", []],
      ["notion", "notion", "ok", ["notion__search"]],
    ]);
    expect(serverStatusText("timeout")).toBe("Timed out");
    expect(serverStatusText("ok")).toBeNull();
    expect(mcpServerLabel("r-crm")).toBe("crm");
  });

  it("a search keeps only the matching tools and drops the empty server", () => {
    expect(groupTools(TOOLS.tools, "issue", TOOLS.servers).map((group) => group.label)).toEqual(["github"]);
  });
});

describe("After a workflow", () => {
  it("is offered in Starts when the catalogue has it; Webhook stays disabled", () => {
    const onKind = vi.fn();
    render(<TriggerStarts kind="trigger.schedule" catalog={catalog} onKind={onKind} />);
    fireEvent.click(screen.getByRole("radio", { name: /After a workflow/ }));
    expect(onKind).toHaveBeenCalledWith("trigger.workflow");
    expect(screen.getByRole("radio", { name: /Webhook/ })).toBeDisabled();
    expect(screen.getAllByRole("radio", { name: /After a workflow/ })).toHaveLength(1);
  });

  it("has a Workflow step that holds its config and its issues", () => {
    expect(stepWizardSteps("trigger.workflow").map((step) => step.label)).toEqual(["Starts", "Workflow", "Test"]);
    expect(wizardStepOfIssue("trigger.workflow", "config.workflow_id")).toBe("workflow");
    expect(wizardStepOfIssue("trigger.workflow", "config")).toBe("workflow");
    expect(kindFields(info("trigger.workflow")).find((field) => field.key === "workflow_id")?.widget).toBe("workflow");
  });

  it("writes the engine's config: the picked workflow (never itself), on which outcome, on / off", async () => {
    const writes: Record<string, unknown>[] = [];
    let config: Record<string, unknown> = defaultConfig(info("trigger.workflow").configSchema);
    const ui = () => (
      <WorkflowTriggerEditor
        nodeId="start"
        selfId="wf-self"
        config={config}
        issues={[]}
        onChange={(next) => {
          config = next;
          writes.push(next);
          view.rerender(ui());
        }}
      />
    );
    const view = render(ui());
    const picker = await screen.findByRole("button", { name: /^Workflow/ });
    expect(picker).toHaveTextContent("Pick a workflow");
    fireEvent.click(picker);
    const list = await screen.findByRole("listbox");
    expect(within(list).queryByText("Daily digest")).toBeNull();
    fireEvent.click(within(list).getByRole("option", { name: /Weekly repo health/ }));
    fireEvent.click(screen.getByRole("radio", { name: "Either" }));
    fireEvent.click(screen.getByRole("switch", { name: "Enabled" }));
    expect(last(writes)).toEqual({ workflow_id: "wf-repo", on: "either", enabled: false });
    expect(api.listWorkflows).toHaveBeenCalledTimes(1);
  });

  it("needs a default for every required input while it is on, like a schedule", () => {
    const inputs = [{ name: "ticket", type: "string" as const, required: true }];
    expect(workflowTriggerProblems({ workflow_id: "wf-repo" }, inputs)[0]).toMatchObject({ field: "config.enabled" });
    expect(workflowTriggerProblems({ workflow_id: "wf-repo", enabled: false }, inputs)).toEqual([]);
    expect(workflowTriggerSubtitle({ on: "failed" })).toEqual({ text: "When it fails", paused: false });
    expect(pickableWorkflows(WORKFLOWS, "wf-self").map((workflow) => workflow.id)).toEqual(["wf-draft", "wf-repo"]);
  });

  it("places Publish's loop / fan-out refusals on the trigger's workflow field, its Workflow step", () => {
    const spec: WorkflowSpec = {
      version: 1,
      name: "B",
      description: "",
      inputs: [],
      nodes: [{ id: "start", kind: "trigger.workflow", label: null, config: { workflow_id: "wf-a" }, position: { x: 0, y: 0 } }],
      edges: [],
    };
    const [loop] = placeServerIssues(
      [
        {
          nodeId: "start",
          path: "nodes[0].config.workflow_id",
          message: "This would start a loop: that workflow already runs after this one.",
          severity: "error",
        },
      ],
      spec,
    );
    expect(loop).toMatchObject({ nodeId: "start", field: "config.workflow_id", severity: "error" });
    expect(wizardStepOfIssue("trigger.workflow", loop.field)).toBe("workflow");
    render(
      <WorkflowTriggerEditor nodeId="start" selfId="wf-b" config={spec.nodes[0].config} issues={[loop]} onChange={vi.fn()} />,
    );
    expect(screen.getByText("This would start a loop: that workflow already runs after this one.")).toBeInTheDocument();
  });

  it("labels the runs it started: After <source>", () => {
    expect(formatTrigger("workflow", "Weekly repo health")).toBe("After Weekly repo health");
    expect(formatTrigger("workflow")).toBe("After a workflow");
    expect(formatTrigger("schedule")).toBe("Schedule");
  });
});

describe("a schedule's missed runs", () => {
  it("reads absent as Run once and writes Skip from the Schedule step", () => {
    expect(readScheduleConfig(defaultScheduleConfig()).missed).toBe("once");
    const writes: Record<string, unknown>[] = [];
    let config = defaultScheduleConfig();
    const ui = () => (
      <TooltipProvider>
        <ScheduleTriggerEditor
          nodeId="start"
          config={config}
          issues={[]}
          onChange={(next) => {
            config = next;
            writes.push(next);
            view.rerender(ui());
          }}
        />
      </TooltipProvider>
    );
    const view = render(ui());
    expect(screen.getByRole("radio", { name: "Run once" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "Skip it" }));
    expect(last(writes)).toMatchObject({ missed: "skip", schedule_kind: "interval" });
    expect(scheduleConfigProblems({ ...defaultScheduleConfig(), missed: "twice" }, [])).toEqual([
      { field: "config.missed", message: "Pick what happens to a missed run: skip it, or run once." },
    ]);
  });

  it("is in the real catalogue's schema with the engine's default", () => {
    const missed = kindFields(info("trigger.schedule")).find((field) => field.key === "missed");
    expect(missed).toMatchObject({ widget: "enum", options: ["skip", "once"], default: "once" });
  });
});

describe("an agent step in the run view", () => {
  /** An agent step whose agent calls a tool, then asks before a second one. */
  function agentRun() {
    const events: WorkflowRunEvent[] = [];
    let seq = 0;
    const push = (type: string, payload: Record<string, unknown>, executionId: string, parent: string | null = null) => {
      seq += 1;
      const nested = executionId.endsWith("/agent");
      events.push({
        seq,
        type,
        nodeId: "ask",
        executionId,
        parentExecutionId: parent,
        payload: {
          type,
          ...payload,
          workflow: {
            runId: "run-1",
            nodeId: "ask",
            executionId,
            parentExecutionId: parent,
            iteration: 1,
            ...(nested ? { agent: { agentId: "research", name: "Research" } } : {}),
          },
        },
        createdAt: `2026-12-14T10:00:${String(seq).padStart(2, "0")}Z`,
      });
    };
    const agent = (type: string, payload: Record<string, unknown>) => push(type, payload, "ask#1/agent", "ask#1");
    push("STEP_STARTED", { stepName: "ask" }, "ask#1");
    push("CUSTOM", { name: "workflow.node_input", value: { config: { agent_id: "research" } } }, "ask#1");
    agent("TOOL_CALL_START", { toolCallId: "t1", toolCallName: "web_search" });
    agent("TOOL_CALL_ARGS", { toolCallId: "t1", delta: '{"query":"rust 2025"}' });
    agent("TOOL_CALL_END", { toolCallId: "t1" });
    agent("TOOL_CALL_RESULT", { toolCallId: "t1", content: '{"hits":3}' });
    agent("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "Found 3 " });
    agent("TEXT_MESSAGE_CONTENT", { messageId: "m1", delta: "results." });
    push(
      "CUSTOM",
      {
        name: "HITL_INTERRUPT",
        value: {
          interrupt: {
            value: {
              type: "workflow.agent_approval",
              nodeId: "ask",
              executionId: "ask#1",
              message: "Research wants to use write_file.",
              payload: { agent: "Research", actions: [{ name: "write_file", args: { path: "a.md" }, description: "Save it" }] },
              allowedDecisions: ["approve", "reject"],
              agentInterruptIds: ["i1"],
            },
          },
        },
      },
      "ask#1",
    );
    return events;
  }

  it("folds the agent's tool calls and text under the step, never as an execution of their own", () => {
    const view = reduceRunEvents(agentRun());
    expect(view.executions.map((execution) => execution.executionId)).toEqual(["ask#1"]);
    const step = view.executions[0];
    expect(step.toolCalls).toEqual([]);
    expect(step.agent).toMatchObject({ agentId: "research", name: "Research", text: "Found 3 results." });
    expect(step.agent?.toolCalls).toEqual([
      { toolCallId: "t1", name: "web_search", args: { query: "rust 2025" }, result: { hits: 3 }, error: false },
    ]);
  });

  it("waits on the agent's approval in place, its tool calls listed", () => {
    const step = reduceRunEvents(agentRun()).executions[0];
    expect(step.status).toBe("waiting");
    expect(step.approval).toMatchObject({
      type: "workflow.agent_approval",
      agent: "Research",
      message: "Research wants to use write_file.",
      actions: [{ name: "write_file", args: { path: "a.md" }, description: "Save it" }],
      allowedDecisions: ["approve", "reject"],
    });
  });

  it("reads the source of a run another workflow started", () => {
    const view = reduceRunEvents([
      {
        seq: 1,
        type: "CUSTOM",
        nodeId: "start",
        executionId: "start#1",
        parentExecutionId: null,
        payload: {
          name: "workflow.node_output",
          value: { output: { trigger: "workflow", source: { workflowId: "wf-repo", runId: "r9", status: "succeeded" } } },
        },
        createdAt: "2026-12-14T10:00:00Z",
      },
    ]);
    expect(afterSourceIdOfRun(view.executions)).toBe("wf-repo");
  });
});

describe("waiting for the list", () => {
  it("loads the user's workflows once for every reader", async () => {
    render(
      <>
        <WorkflowTriggerEditor nodeId="a" selfId={null} config={{}} issues={[]} onChange={vi.fn()} />
        <WorkflowTriggerEditor nodeId="b" selfId={null} config={{}} issues={[]} onChange={vi.fn()} />
      </>,
    );
    await waitFor(() => expect(screen.getAllByRole("button", { name: /^Workflow/ })).toHaveLength(2));
    expect(api.listWorkflows).toHaveBeenCalledTimes(1);
    expect(api.listWorkflows).toHaveBeenCalledWith("u1");
  });
});
