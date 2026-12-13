// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Outlet, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The canvas builder as a page (plan 37 P3+P4): the start screen, building a
 * team on the canvas down to the third level, the restore banner, the leave
 * guard, the two-step save with Retry, the YAML help with the server's
 * live lists, and Replace from YAML on an existing agent. React Flow is swapped for a light stand-in that renders the
 * builder's own node components.
 */

const api = vi.hoisted(() => ({
  // The picker list (plan 47): the models of the user's active providers.
  getProviderModels: vi.fn(async () => [
    {
      id: "openai",
      name: "OpenAI",
      models: [
        { spec: "openai:gpt-5", name: "GPT-5", contextWindow: 400000, maxOutput: null, reasoning: true, effortLevels: [], defaultEffort: null, inputs: [], releaseDate: null },
        { spec: "openai:gpt-4o-mini", name: "GPT-4o mini", contextWindow: 128000, maxOutput: null, reasoning: false, effortLevels: [], defaultEffort: null, inputs: [], releaseDate: null },
      ],
    },
  ]),
  getProviders: vi.fn(async () => [
    { id: "openai", name: "OpenAI", kind: "builtin", needsKey: true, state: "active", brokenReason: null, validatedAt: null, lastCheckedAt: null, modelCount: 2, keyHint: null, createdAt: null },
  ]),
  getBuiltinTools: vi.fn(async () => [
    { name: "write_file", description: "Create a file.", group: "Filesystem", hitlDefault: true, locked: false, gateable: true, mainOnly: false },
    { name: "execute", description: "Run code.", group: "Execution", hitlDefault: true, locked: true, gateable: true, mainOnly: false },
    { name: "ask_user", description: "Ask you.", group: "Interaction", hitlDefault: false, locked: false, gateable: false, mainOnly: true },
  ]),
  getAgentTools: vi.fn(async () => ({ agentSlug: "x", tools: [] })),
  validateMyAgent: vi.fn(async () => ({ valid: true, errors: [], issues: [] })),
  renderMyAgentYaml: vi.fn(async () => "name: X\n"),
  setAgentToolApprovals: vi.fn(async () => ({ agentSlug: "x", tools: [] })),
  setAgentToolsEnabled: vi.fn(async () => ({ agentSlug: "x", tools: [] })),
  // The user's MCP servers (Plugins → MCP servers): none unless a test adds one.
  getMcpServers: vi.fn(async (): Promise<McpServersResponse> => ({ servers: [], catalogue: [], secretsWindow: false })),
  importMyAgent: vi.fn(),
}));

vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  // The builder's Approvals read "Now" under your last approval mode (plan 39).
  getLastApprovalMode: vi.fn(async () => "ask_changes"),
  ...api,
}));

vi.mock("@xyflow/react", () => {
  type MockNode = { id: string; type: string; data: unknown; ariaLabel?: string };
  const ReactFlow = ({
    nodes,
    nodeTypes,
    onNodeClick,
  }: {
    nodes: MockNode[];
    nodeTypes: Record<string, (props: { id: string; data: unknown }) => JSX.Element>;
    onNodeClick?: (event: unknown, node: MockNode) => void;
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
            onClick={(event) => onNodeClick?.(event, node)}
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
    useReactFlow: () => ({ fitView: vi.fn(), getViewport: () => ({ x: 0, y: 0, zoom: 1 }), setCenter: vi.fn() }),
    Handle: () => null,
    Controls: () => null,
    Background: () => null,
    BaseEdge: () => null,
    getSmoothStepPath: () => [""],
    Position: { Top: "top", Bottom: "bottom" },
    BackgroundVariant: { Dots: "dots" },
  };
});

import AgentBuilderPage from "@/features/agents/pages/AgentBuilderPage";
import type { AgentsPageContext } from "@/features/agents/context";
import type { UserAgentsHandlers } from "@/features/agents/hooks/useUserAgents";
import { draftStorageKey, writeStoredDraft } from "@/features/agents/lib/draftStorage";
import { emptyDraft } from "@/features/agents/lib/agentSpec";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { Agent, McpServer, McpServersResponse } from "@/shared/lib/types";

const created: Agent = {
  id: "c9",
  name: "Market Researcher",
  description: "",
  icon: (() => null) as unknown as Agent["icon"],
  isActive: true,
  kind: "custom",
};

const userAgents = (over: Partial<UserAgentsHandlers> = {}): UserAgentsHandlers => ({
  myAgents: [],
  loadingMyAgents: false,
  refreshMyAgents: vi.fn(async () => {}),
  getAgentDefinition: vi.fn(async () => null),
  validateAgent: vi.fn(async () => ({ valid: true, errors: [], issues: [] })),
  createAgent: vi.fn(async () => created),
  updateAgent: vi.fn(async () => created),
  deleteAgent: vi.fn(async () => true),
  busyAgentId: null,
  ...over,
});

const context = (over: Partial<AgentsPageContext> = {}): AgentsPageContext => ({
  userId: "u1",
  agents: [],
  mySkills: [],
  skills: {
    selections: {},
    ensureLoaded: vi.fn(async () => {}),
    isLoading: () => false,
    toggleSkill: vi.fn(async () => {}),
    isToggling: () => false,
  },
  pluginsPath: (tab) => `/plugins?tab=${tab}`,
  userAgents: userAgents(),
  refreshCatalog: vi.fn(async () => {}),
  onChatWith: vi.fn(),
  onSchedule: vi.fn(),
  onClose: vi.fn(),
  ...over,
});

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
}

function renderAt(path: string, ctx: AgentsPageContext = context()) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <SidebarProvider>
      <TooltipProvider>
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/agents" element={<Outlet context={ctx} />}>
              <Route index element={<p>Gallery</p>} />
              <Route path="new" element={<AgentBuilderPage mode="create" />} />
              <Route path=":agentId" element={<p>Agent page</p>} />
              <Route path=":agentId/edit" element={<AgentBuilderPage mode="edit" />} />
            </Route>
          </Routes>
          <Where />
        </MemoryRouter>
      </TooltipProvider>
    </SidebarProvider>
    </QueryClientProvider>,
  );
  return ctx;
}

const where = () => screen.getByTestId("where").textContent;
const canvasNode = (label: RegExp) =>
  screen.getAllByRole("group").find((el) => label.test(el.getAttribute("aria-label") ?? ""))!;

beforeEach(() => {
  window.localStorage.clear();
  vi.clearAllMocks();
});

describe("starting a new agent", () => {
  it("offers the canvas and an import, and opens the canvas", async () => {
    renderAt("/agents/new");
    expect(await screen.findByRole("button", { name: /Import a YAML/ })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /Start on the canvas/ }));
    expect(where()).toBe("/agents/new?via=canvas");
    expect(await screen.findByRole("textbox", { name: "Agent name" })).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: "Add a sub-agent" })).toBeInTheDocument();
  });
});

describe("building a team on the canvas", () => {
  it("adds sub-agents three levels deep and no further", async () => {
    renderAt("/agents/new?via=canvas");
    fireEvent.click(await screen.findByRole("button", { name: "Add a sub-agent" }));
    expect(await screen.findByText(/Sub-agent · level 1 of 3/)).toBeInTheDocument();
    const name = await screen.findByPlaceholderText("fact-checker");
    fireEvent.change(name, { target: { value: "Researcher One" } });
    // The name keeps to the slug's shape as it is typed.
    expect(name).toHaveValue("researcher-one");

    fireEvent.click(screen.getByRole("button", { name: "Add a sub-agent under researcher-one" }));
    expect(await screen.findByText(/level 2 of 3/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Add a sub-agent under this sub-agent" }));
    expect(await screen.findByText(/level 3 of 3/)).toBeInTheDocument();

    const third = canvasNode(/level 3 of 3/);
    expect(within(third).queryByRole("button", { name: /Add a sub-agent under/ })).toBeNull();
    expect(within(third).getByLabelText(/Level 3 of 3/)).toBeInTheDocument();
    // …and the inspector says why.
    expect(await screen.findByText(/three levels is the most/)).toBeInTheDocument();
  });

  it("asks before deleting a node that has a team", async () => {
    renderAt("/agents/new?via=canvas");
    fireEvent.click(await screen.findByRole("button", { name: "Add a sub-agent" }));
    fireEvent.change(await screen.findByPlaceholderText("fact-checker"), { target: { value: "lead" } });
    fireEvent.click(screen.getByRole("button", { name: "Add a sub-agent under lead" }));
    await screen.findByText(/level 2 of 3/);

    fireEvent.click(within(canvasNode(/^lead,/)).getByRole("button", { name: "Delete lead" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/1 sub-agent below it/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete" }));
    await waitFor(() => expect(screen.getAllByRole("group")).toHaveLength(2));
    expect(screen.getByRole("button", { name: "Add a sub-agent" })).toBeInTheDocument();
  });
});

describe("unsaved work", () => {
  it("offers to restore what an earlier visit left, and restores it", async () => {
    writeStoredDraft(draftStorageKey("u1", null), { ...emptyDraft(), name: "Left Behind" }, Date.now());
    renderAt("/agents/new?via=canvas");
    expect(await screen.findByText(/Restore unsaved changes from/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Restore" }));
    expect(screen.getByRole("textbox", { name: "Agent name" })).toHaveValue("Left Behind");
    await waitFor(() => expect(screen.queryByText(/Restore unsaved changes from/)).toBeNull());
  });

  it("asks before leaving with unsaved changes", async () => {
    renderAt("/agents/new?via=canvas");
    fireEvent.change(await screen.findByRole("textbox", { name: "Agent name" }), {
      target: { value: "Half Done" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Leave without saving?")).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep editing" }));
    expect(where()).toBe("/agents/new?via=canvas");
    fireEvent.click(screen.getByRole("button", { name: "Agents" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Leave" }));
    await waitFor(() => expect(where()).toBe("/agents"));
  });
});

describe("saving", () => {
  const fill = async () => {
    fireEvent.change(await screen.findByRole("textbox", { name: "Agent name" }), {
      target: { value: "Market Researcher" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Instructions/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: /^Instructions/ }), {
      target: { value: "You research." },
    });
    fireEvent.click(screen.getByRole("button", { name: /Approvals/ }));
    // One "Ask first" switch per tool, in the built-ins' card (open at first); write_file starts on.
    fireEvent.click(await screen.findByRole("switch", { name: "write_file: asks you" }));
    expect(screen.getByRole("switch", { name: "write_file: asks you" })).toHaveAttribute("aria-checked", "false");
  };

  it("creates the agent, then saves the approval choices, and lands on its page", async () => {
    const ctx = renderAt("/agents/new?via=canvas");
    await fill();
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(where()).toBe("/agents/c9"));
    const [payload] = (ctx.userAgents.createAgent as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(payload.spec).toMatchObject({ slug: "market-researcher", name: "Market Researcher" });
    expect(payload.spec).not.toHaveProperty("hitl");
    expect(api.setAgentToolApprovals).toHaveBeenCalledWith("u1", "c9", { write_file: false });
  });

  it("stays on Approvals with Retry when the choices fail to save", async () => {
    api.setAgentToolApprovals.mockRejectedValueOnce(new Error("down"));
    const ctx = renderAt("/agents/new?via=canvas");
    await fill();
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText(/The agent is saved, but these choices aren/)).toBeInTheDocument();
    expect(where()).toBe("/agents/new?via=canvas&section=approvals");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(where()).toBe("/agents/c9"));
    // The agent was created once; Retry only re-sent the choices.
    expect(ctx.userAgents.createAgent).toHaveBeenCalledTimes(1);
    expect(api.setAgentToolApprovals).toHaveBeenCalledTimes(2);
  });

  it("doesn't save past a builder issue, and takes the user to it", async () => {
    const ctx = renderAt("/agents/new?via=canvas");
    await screen.findByRole("textbox", { name: "Agent name" });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Create" }));
    });
    expect(ctx.userAgents.createAgent).not.toHaveBeenCalled();
    expect(await screen.findByText("Give the agent a name.")).toBeInTheDocument();
  });
});

describe("the YAML help", () => {
  it("opens beside the import with the live models and built-in tools", async () => {
    renderAt("/agents/new?via=import");
    fireEvent.click(await screen.findByRole("button", { name: /How to write an agent.yaml/ }));
    const panel = await screen.findByRole("dialog");
    expect(within(panel).getByText("A complete example")).toBeInTheDocument();
    const models = await within(panel).findByLabelText("Allowed models");
    await waitFor(() => expect(within(models).getByText("openai:gpt-4o-mini")).toBeInTheDocument());
    const tools = within(panel).getByLabelText("Built-in tools");
    expect(within(tools).getByText("write_file")).toBeInTheDocument();
    expect(within(tools).getByText("always asks")).toBeInTheDocument();
    expect(within(tools).getByText("never asks")).toBeInTheDocument();
    expect(panel.querySelector("#yaml-help-subagents-tools")).not.toBeNull();
  });
});

describe("replace from YAML", () => {
  const detail = {
    id: "c9",
    slug: "market-researcher",
    name: "Market Researcher",
    description: "",
    icon: "Bot",
    version: "1.0.0",
    type: "deep agent",
    spec: { slug: "market-researcher", name: "Market Researcher", prompt: "./AGENT.md", model: { main: "openai:gpt-5" } },
    files: [{ path: "AGENT.md", content: "Old.", encoding: "utf-8" as const }],
  };
  const editing = () => {
    const handlers = userAgents({ getAgentDefinition: vi.fn(async () => detail) });
    return context({ agents: [created], userAgents: handlers });
  };

  it("is offered in the YAML view of an existing agent", async () => {
    renderAt("/agents/c9/edit", editing());
    fireEvent.click(await screen.findByRole("button", { name: /^YAML/ }));
    fireEvent.click(await screen.findByRole("button", { name: "Replace from YAML…" }));
    await waitFor(() => expect(where()).toBe("/agents/c9/edit?via=import"));
    expect(await screen.findByText("Nothing changes until you replace Market Researcher.")).toBeInTheDocument();
  });

  it("checks the YAML as an update of the agent, and replaces it once confirmed", async () => {
    api.importMyAgent.mockResolvedValue({
      valid: true,
      errors: [],
      issues: [],
      spec: { ...detail.spec, name: "Market Researcher", description: "Sharper." },
      files: [{ path: "AGENT.md", content: "New.", encoding: "utf-8" }],
    });
    const ctx = renderAt("/agents/c9/edit?via=import", editing());
    fireEvent.click(await screen.findByRole("tab", { name: /Paste YAML/ }));
    fireEvent.change(screen.getByLabelText("agent.yaml"), { target: { value: "name: Market Researcher\n" } });
    fireEvent.click(screen.getByRole("button", { name: "Check it" }));
    await waitFor(() =>
      expect(api.importMyAgent).toHaveBeenCalledWith("u1", expect.objectContaining({ replacing: "c9" })),
    );

    fireEvent.click(await screen.findByRole("button", { name: "Replace Market Researcher" }));
    expect(ctx.userAgents.updateAgent).not.toHaveBeenCalled();
    fireEvent.click(await screen.findByRole("button", { name: "Replace" }));
    await waitFor(() =>
      expect(ctx.userAgents.updateAgent).toHaveBeenCalledWith(
        "c9",
        expect.objectContaining({ files: [{ path: "AGENT.md", content: "New.", encoding: "utf-8" }] }),
        { quiet: true },
      ),
    );
    expect(ctx.userAgents.createAgent).not.toHaveBeenCalled();
    await waitFor(() => expect(where()).toBe("/agents/c9"));
  });
});

describe("the model list", () => {
  it("says when the models can't be read, and reads them again on Try again", async () => {
    api.getProviderModels.mockRejectedValueOnce(new Error("down"));
    renderAt("/agents/new?via=canvas");
    expect(await screen.findByText(/Couldn.t load the models/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(api.getProviderModels).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(/Couldn.t load the models/)).not.toBeInTheDocument());
  });
});

describe("MCP tools in the builder", () => {
  const github: McpServer = {
    id: "github",
    kind: "catalogue",
    catalogueId: "github",
    name: "GitHub",
    url: "https://api.githubcopilot.com/mcp/",
    transport: "streamable_http",
    authType: "token",
    authHeader: null,
    enabled: true,
    trusted: false,
    webSearch: false,
    health: "ok",
    lastCheckedAt: null,
    lastErrorCode: null,
    tools: [
      { name: "create_issue", description: "Open an issue in a repository", readOnly: false, destructive: false },
      { name: "search_code", description: "Search code across repositories", readOnly: true, destructive: false },
    ],
    secret: { state: "saved", hint: null, createdAt: null, lastUsedAt: null, usesToday: null },
    oauth: null,
    pendingToolChange: null,
    key: null,
    logoHost: null,
    disabledTools: [],
    lastLatencyMs: null,
  };
  const notion: McpServer = { ...github, id: "notion", catalogueId: "notion", name: "Notion", url: "https://mcp.notion.com/mcp", oauth: { state: "connect_needed" } };

  const fillAndPick = async () => {
    api.getMcpServers.mockResolvedValue({ servers: [github, notion], catalogue: [], secretsWindow: false });
    const ctx = renderAt("/agents/new?via=canvas");
    fireEvent.change(await screen.findByRole("textbox", { name: "Agent name" }), {
      target: { value: "Market Researcher" },
    });
    fireEvent.click(screen.getByRole("button", { name: /Instructions/ }));
    fireEvent.change(await screen.findByRole("textbox", { name: /^Instructions/ }), {
      target: { value: "You research." },
    });
    fireEvent.click(screen.getByRole("button", { name: /^Tools/ }));
    // Each server is a card; one that needs a sign-in says so and can't be switched.
    expect(await screen.findByText("Connect needed")).toBeInTheDocument();
    expect(screen.getByRole("switch", { name: /Notion: switch every tool on/ })).toBeDisabled();
    expect(screen.getByText(/0 of 2 on/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show GitHub's tools" }));
    fireEvent.click(await screen.findByRole("switch", { name: "create_issue: off for this agent" }));
    expect(screen.getByText(/1 of 2 on/)).toBeInTheDocument();
    expect(screen.getByText("1 on")).toBeInTheDocument();
    return ctx;
  };

  it("lists the user's servers and switches the picked tools on after the agent is created", async () => {
    const ctx = await fillAndPick();
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(where()).toBe("/agents/c9"));
    // Never in the definition: the picks are per-agent choices, saved once the agent exists.
    const [payload] = (ctx.userAgents.createAgent as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.stringify(payload)).not.toContain("create_issue");
    expect(api.setAgentToolsEnabled).toHaveBeenCalledTimes(1);
    expect(api.setAgentToolsEnabled).toHaveBeenCalledWith("u1", "c9", ["github/create_issue"], true);
    const createdAt = (ctx.userAgents.createAgent as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(api.setAgentToolsEnabled.mock.invocationCallOrder[0]).toBeGreaterThan(createdAt);
  });

  it("stays on Tools with Retry when the tool choices fail to save", async () => {
    api.setAgentToolsEnabled.mockRejectedValueOnce(new Error("down"));
    const ctx = await fillAndPick();
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    expect(await screen.findByText(/The agent is saved, but these tool choices aren/)).toBeInTheDocument();
    expect(where()).toBe("/agents/new?via=canvas&section=tools");
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(where()).toBe("/agents/c9"));
    expect(ctx.userAgents.createAgent).toHaveBeenCalledTimes(1);
    expect(api.setAgentToolsEnabled).toHaveBeenCalledTimes(2);
  });

  it("lists a picked MCP tool in its server's card in Approvals, and its switch sets the approval", async () => {
    await fillAndPick();
    fireEvent.click(screen.getByRole("button", { name: /^Approvals/ }));
    expect(await screen.findByText("1 used")).toBeInTheDocument();
    // execute always asks and ask_user never does: greyed switches, said in their line.
    expect(screen.getByRole("switch", { name: "execute: asks you" })).toBeDisabled();
    expect(screen.getByRole("switch", { name: "ask_user: asks you" })).toBeDisabled();
    expect(screen.getByText(/Never asks · Ask you\./)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Show GitHub's tools" }));
    const row = await screen.findByRole("switch", { name: "create_issue: asks you" });
    // Only the tools switched on are the agent's.
    expect(screen.queryByRole("switch", { name: "search_code: asks you" })).toBeNull();
    // Never marked Trusted, yet nothing is locked: its tool asks by default and
    // switching it off is this user's choice (trust plays no part in approvals).
    expect(row).toHaveAttribute("aria-checked", "true");
    fireEvent.click(row);
    expect(row).toHaveAttribute("aria-checked", "false");
    fireEvent.click(screen.getByRole("button", { name: "Create" }));
    await waitFor(() => expect(where()).toBe("/agents/c9"));
    expect(api.setAgentToolApprovals).toHaveBeenCalledWith("u1", "c9", { "github/create_issue": false });
    // Tools first: the approval of an MCP tool needs its row on.
    expect(api.setAgentToolsEnabled.mock.invocationCallOrder[0]).toBeLessThan(
      api.setAgentToolApprovals.mock.invocationCallOrder[0],
    );
  });
});
