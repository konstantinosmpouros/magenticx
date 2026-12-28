// @vitest-environment happy-dom
import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Plugins page (plans 39, 51 and 58): two tabs, Connectors and Skills,
 * each with what the user has on top and Browse under it; older links
 * rewritten in place; the builder, a connector's page and a skill's page as
 * inner pages with a breadcrumb; your skills (each opening its page, which
 * holds the per-agent switches and a confirmed Remove); your connectors (what
 * needs you first, with the button that settles it); a connector's page (an
 * on/off switch that is optimistic with a rollback, the ⋯ menu with Test and a
 * confirmed Remove and no Trusted switch, the tool-change review, a switch per
 * tool); an agent's Skills tab, the Tools tab's "Not in your Plugins" line;
 * and the old Settings tab ids that now open this page.
 */

const { api, toast, ws } = vi.hoisted(() => ({
  api: {
    getMcpServers: vi.fn(),
    addMcpServer: vi.fn(),
    updateMcpServer: vi.fn(),
    deleteMcpServer: vi.fn(),
    testMcpServer: vi.fn(),
    testNewMcpServer: vi.fn(),
    getMcpConfig: vi.fn(),
    previewMcpConfig: vi.fn(),
    applyMcpConfig: vi.fn(),
    startMcpOAuth: vi.fn(),
    secretsStepUpUrl: vi.fn(),
    getPlatformSkills: vi.fn(),
    getPlatformSkillDetail: vi.fn(),
    searchCatalogue: vi.fn(),
    getMySkills: vi.fn(),
    getCatalogueSkillDetail: vi.fn(),
    getUserAgentSkills: vi.fn(),
    enableUserAgentSkill: vi.fn(),
    disableUserAgentSkill: vi.fn(),
  },
  toast: vi.fn(),
  ws: { current: {} as Record<string, unknown> },
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));
vi.mock("@/app/workspaceContext", () => ({ useChatWorkspaceContext: () => ws.current }));

import {
  legacyRedirect,
  mcpServerPath,
  parseSkillsView,
  pluginsPath,
  skillPath,
} from "@/features/plugins/lib/routes";
import { parseKind, parseSection } from "@/features/plugins/lib/browse";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { serverAttention, toolSummary } from "@/features/plugins/lib/mcpServers";
import { useSkills } from "@/features/plugins/hooks/useSkills";
import { AgentSkills } from "@/features/agents/components/detail/AgentSkills";
import { ToolList } from "@/features/agents/components/detail/ToolList";
import { DETAIL_SECTIONS } from "@/features/agents/lib/routes";
import { useSettingsPanels } from "@/features/settings/hooks/useSettingsPanels";
import { pluginsKindForSettingsTab, resolveSettingsTab } from "@/features/settings/lib/settingsTabs";
import { NAV_ITEMS } from "@/features/settings/components/profile_parts/ProfileSidebar";
import { AgentToolRowSchema, McpServersResponseWireSchema } from "@/shared/lib/schemas";
import type { AgentToolRow, UserSkill } from "@/shared/lib/types";
import { mcpList, myTools, notion, server, tavily } from "./fixtures/mcpServers";
import { findRow, getRow, queryRow, renderPluginsPage } from "./fixtures/pluginsPage";

const renderPlugins = (path: string, over: Record<string, unknown> = {}) => renderPluginsPage(path, ws, over);

const where = () => screen.getByTestId("where").textContent;
const kindTabs = () => within(screen.getByRole("tablist", { name: "Kind" }));
const NO_KEY = { state: "missing", hint: null, createdAt: null, lastUsedAt: null, usesToday: null } as const;

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  localStorage.clear();
  api.getPlatformSkills.mockResolvedValue([]);
  api.searchCatalogue.mockResolvedValue({
    results: [],
    total: 0,
    limit: 6,
    offset: 0,
    remoteEnabled: true,
  });
  api.getMcpServers.mockResolvedValue(mcpList());
});

async function openMenu(name: string) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `More for ${name}` }), { key: "Enter" });
  return screen.findByRole("menu");
}

describe("the Plugins page", () => {
  it("has two tabs, Connectors first, and keeps the chosen one in the URL", async () => {
    renderPlugins("/plugins");
    expect(screen.getByRole("heading", { level: 1, name: "Plugins" })).toBeTruthy();
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(kindTabs().getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Connectors", "Skills"]);
    expect(await findRow("GitHub")).toBeTruthy();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "plugins-tab-connector");

    fireEvent.keyDown(kindTabs().getByRole("tab", { name: /^Connectors/ }), { key: "ArrowRight" });
    expect(where()).toBe("/plugins?kind=skill");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "plugins-tab-skill");
    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    expect(where()).toBe("/plugins");
  });

  it("shows six of yours, and the rest behind See all, which the URL keeps", async () => {
    const many = Array.from({ length: 8 }, (_, i) => server({ id: `r-own${i + 1}`, name: `Own ${i + 1}` }));
    api.getMcpServers.mockResolvedValue(mcpList({ servers: many }));
    renderPlugins("/plugins");
    const yours = await screen.findByRole("region", { name: "Your connectors" });
    expect(within(yours).getAllByRole("article")).toHaveLength(6);
    fireEvent.click(within(yours).getByRole("button", { name: /^See all 8/ }));
    expect(where()).toBe("/plugins?section=yours");
    expect(screen.getAllByRole("article")).toHaveLength(8);
    expect(queryRow("GitHub")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connectors" }));
    expect(where()).toBe("/plugins");
  });

  it("sends an older link where its content lives now", async () => {
    renderPlugins("/plugins?tab=mcp&oauth=done");
    await waitFor(() => expect(where()).toBe("/plugins?section=yours"));
    const redirect = (query: string) => legacyRedirect(new URLSearchParams(query))?.toString();
    expect(redirect("tab=skills")).toBe("kind=skill&section=yours");
    // The bridge's sign-in returns still say `tab=installed`.
    expect(redirect("tab=installed&reauth=done")).toBe("reauth=done&section=yours");
    expect(redirect("show=installed&kind=skill")).toBe("kind=skill&section=yours");
    expect(redirect("hide=1&need=key&show=new")).toBe("");
    expect(redirect("view=catalogue")).toBe("kind=skill");
    expect(redirect("tab=browse")).toBe("");
    // The two lists of servers are one now.
    expect(redirect("kind=mcp&q=git")).toBe("q=git");
    expect(redirect("kind=connector")).toBe("");
    expect(redirect("kind=skill&section=developer")).toBeUndefined();
  });

  it("opens the New connector dialog and the skill builder from Add", async () => {
    renderPlugins("/plugins");
    fireEvent.keyDown(screen.getByRole("button", { name: "Add" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Connector by URL" }));
    const dialog = await screen.findByRole("dialog", { name: "New connector" });
    expect(within(dialog).getByRole("textbox", { name: /URL/i })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New connector" })).toBeNull());
    expect(where()).toBe("/plugins");

    fireEvent.keyDown(screen.getByRole("button", { name: "Add" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "New skill" }));
    expect(where()).toBe("/plugins?view=create");
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("heading", { level: 1, name: "New skill" })).toBeTruthy();

    // Back steps back in history: Forward returns to the builder.
    fireEvent.click(screen.getByRole("button", { name: "Back to Plugins" }));
    expect(where()).toBe("/plugins");
    fireEvent.click(screen.getByRole("button", { name: "browser forward" }));
    expect(where()).toBe("/plugins?view=create");
  });

  it("opens an inner page from a link, and its Back replaces it with the page", async () => {
    renderPlugins("/plugins?view=create");
    expect(await screen.findByRole("heading", { level: 1, name: "New skill" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to Plugins" }));
    expect(where()).toBe("/plugins");
    expect(screen.getByRole("heading", { level: 1, name: "Plugins" })).toBeTruthy();
  });

  it("reads the URL safely and builds its links", () => {
    const at = (query: string) => new URLSearchParams(query);
    expect(parseKind(at("kind=skill"))).toBe("skill");
    expect(parseKind(at("kind=nonsense"))).toBe("connector");
    expect(parseSection(at("section=dev"))).toBe("dev");
    // A category belongs to its own tab.
    expect(parseSection(at("section=developer"))).toBeNull();
    expect(parseSection(at("kind=skill&section=developer"))).toBe("developer");
    expect(pluginsPath()).toBe("/plugins");
    expect(pluginsPath("skill")).toBe("/plugins?kind=skill");
    expect(pluginsPath("connector", "yours")).toBe("/plugins?section=yours");
    expect(mcpServerPath("r-my tools")).toBe("/plugins/mcp/r-my%20tools");
    expect(parseSkillsView("create")).toBe("create");
    expect(parseSkillsView("catalogue")).toBe("list");
    expect(parseSkillsView(null)).toBe("list");
  });
});

describe("your skills", () => {
  const pool: UserSkill[] = [
    {
      name: "weekly-report",
      type: "custom",
      description: "Turns notes into a weekly report.",
      source_path: "",
      category: "",
      provenance: null,
    },
    {
      name: "claude-api",
      type: "remote",
      description: "Reference for the Claude API.",
      source_path: "",
      category: "dev",
      provenance: {
        sourceId: "anthropic",
        sourceLabel: "anthropics/skills",
        commit: "e4bb5d960d87126ff3b3a8af1a104b7db67560ba",
        licence: null,
        upstreamUrl: "https://github.com/anthropics/skills/tree/e4bb5d9/skills/claude-api",
      },
    },
  ];
  const inCatalogue = (name: string) => ({
    sourceId: "anthropic", sourceLabel: "anthropics/skills", skillId: name, name, description: `${name} skill`,
    category: "dev", section: "developer", licence: null, commit: null, upstreamUrl: null,
  });

  it("are on top of the Skills tab, and never again in Browse", async () => {
    api.searchCatalogue.mockResolvedValue({
      results: [inCatalogue("claude-api"), inCatalogue("mcp-builder")], total: 2, limit: 12, offset: 0, remoteEnabled: true,
    });
    renderPlugins("/plugins?kind=skill", { mySkills: pool });
    const yours = await screen.findByRole("region", { name: "Your skills" });
    expect(within(yours).getAllByRole("article")).toHaveLength(2);
    expect(within(getRow("weekly-report")).getByText("Turns notes into a weekly report.")).toBeTruthy();
    const browse = await screen.findByRole("region", { name: "Developer tools" });
    expect(within(browse).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual(["mcp-builder"]);
    expect(within(browse).getByRole("button", { name: "Add mcp-builder" })).toBeTruthy();
  });

  it("open their page from the row, and the breadcrumb returns to the list they came from", async () => {
    renderPlugins("/plugins?kind=skill&section=yours", { mySkills: pool });
    fireEvent.click(within(await findRow("claude-api")).getByRole("button", { name: "claude-api" }));
    expect(where()).toBe("/plugins/skill/claude-api");
    expect(await screen.findByRole("heading", { level: 2, name: "claude-api" })).toBeTruthy();
    expect(ws.current.ensureSkillDetail).toHaveBeenCalledWith("claude-api");
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    fireEvent.click(crumbs.getByRole("button", { name: "Skills" }));
    expect(where()).toBe("/plugins?kind=skill&section=yours");
  });

  it("say so when there are none, over what can be added", async () => {
    renderPlugins("/plugins?kind=skill");
    expect(await screen.findByText("None yet. Add one below, or make your own.")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Browse" })).toBeTruthy();
  });

  it("are found by a search, which says nothing matches only when nothing does", async () => {
    renderPlugins("/plugins?kind=skill", { mySkills: pool });
    const search = screen.getByRole("searchbox", { name: "Search plugins" });
    fireEvent.change(search, { target: { value: "weekly" } });
    expect(within(await screen.findByRole("region", { name: "Your skills" })).getAllByRole("article")).toHaveLength(1);
    await waitFor(() => expect(kindTabs().getByRole("tab", { name: /^Skills/ }).textContent).toContain("1"));
    expect(screen.queryByText("Nothing matches")).toBeNull();
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Create “zzz” as a skill" }));
    expect(where()).toContain("view=create");
  });
});

describe("a skill's page", () => {
  const pool: UserSkill[] = [
    {
      name: "weekly-report",
      type: "custom",
      description: "Turns notes into a weekly report.",
      source_path: "",
      category: "Writing",
      provenance: null,
    },
  ];
  const detail = {
    "weekly-report": {
      ...pool[0],
      content: "---\nname: weekly-report\n---\n\n# Weekly report\n\nWrite it.",
      files: [{ path: "SKILL.md", content: "# Weekly report", encoding: "utf-8", size: 2048 }],
    },
  };
  const agents = Array.from({ length: 7 }, (_, i) => ({
    id: `a${i + 1}`,
    name: `Agent ${i + 1}`,
    description: "",
    icon: () => null,
    type: "deep agent",
    isActive: true,
  }));

  beforeEach(() => {
    useWorkspaceStore.setState({ agents: agents as never });
  });

  it("shows the skill, SKILL.md rendered, and its agents five to a page, the enabled first", async () => {
    renderPlugins("/plugins/skill/weekly-report", {
      mySkills: pool,
      mySkillDetails: detail,
      skillSelections: Object.fromEntries(agents.map((a) => [a.id, a.id === "a6" ? ["weekly-report"] : []])),
    });
    expect(await screen.findByRole("heading", { level: 2, name: "weekly-report" })).toBeTruthy();
    expect(screen.getByText("Custom · made in the Skill Builder")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Weekly report" })).toBeTruthy();
    expect(screen.getByText("Enabled on 1 of 7 agents")).toBeTruthy();
    expect(screen.getByText("1 of 7 agents")).toBeTruthy();
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(5);
    expect(switches[0]).toHaveAttribute("aria-label", "weekly-report on Agent 6");
    expect(switches[0]).toHaveAttribute("aria-checked", "true");

    const pages = within(screen.getByRole("navigation", { name: "Agent pages" }));
    expect(pages.getByText("1 / 2")).toBeTruthy();
    fireEvent.click(pages.getByRole("button", { name: "Next agents" }));
    expect(screen.getAllByRole("switch")).toHaveLength(2);

    fireEvent.click(screen.getByRole("button", { name: "Search agents" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find an agent" }), { target: { value: "3" } });
    expect(screen.getAllByRole("switch")).toHaveLength(1);
    fireEvent.click(screen.getByRole("switch", { name: "weekly-report on Agent 3" }));
    expect(ws.current.toggleUserAgentSkill).toHaveBeenCalledWith("a3", "weekly-report");
  });

  it("adds a catalogue skill from its page", async () => {
    api.getCatalogueSkillDetail.mockResolvedValue({
      sourceId: "anthropic",
      sourceLabel: "anthropics/skills",
      skillId: "pdf",
      name: "pdf",
      description: "PDF files.",
      category: "Documents",
      licence: "MIT",
      commit: "abcdef1234",
      upstreamUrl: null,
      content: "# PDF",
      files: [],
    });
    renderPlugins("/plugins/skill/pdf?source=anthropic");
    expect(await screen.findByRole("heading", { level: 2, name: "pdf" })).toBeTruthy();
    expect(api.getCatalogueSkillDetail).toHaveBeenCalledWith("anthropic", "pdf");
    expect(screen.getByText("Add it first; then pick the agents.")).toBeTruthy();
    expect(screen.getByText("abcdef1")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add skill" }));
    await waitFor(() => expect(ws.current.handleAddRemoteSkill).toHaveBeenCalledWith("anthropic", "pdf"));
  });

  it("asks before removing a skill, then leaves its page", async () => {
    renderPlugins("/plugins/skill/weekly-report", { mySkills: pool, mySkillDetails: detail });
    fireEvent.click(await screen.findByRole("button", { name: "Remove weekly-report" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove weekly-report?" });
    const remove = ws.current.handleRemoveSkillFromPool as ReturnType<typeof vi.fn>;
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("weekly-report"));
    await waitFor(() => expect(where()).toBe("/plugins?kind=skill"));
  });

  it("says when a skill is not there", async () => {
    renderPlugins("/plugins/skill/gone");
    expect(await screen.findByText("This skill isn't here")).toBeTruthy();
    expect(skillPath("a b", "src")).toBe("/plugins/skill/a%20b?source=src");
  });
});

describe("your connectors", () => {
  it("say how each is let in, or that it is off, and open its page", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({
        servers: [
          tavily(),
          server({ id: "github", kind: "catalogue", catalogueId: "github", name: "GitHub", authType: "token", secret: { ...NO_KEY, state: "saved" } }),
          server({ id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather" }),
          server({ id: "linear", kind: "catalogue", catalogueId: "linear", name: "Linear", enabled: false }),
        ],
      }),
    );
    renderPlugins("/plugins");
    expect(within(await findRow("Tavily")).getByText("Added by you · mcp.tavily.com")).toBeTruthy();
    expect(within(getRow("GitHub")).getByText("Your key")).toBeTruthy();
    expect(within(getRow("Weather")).getByText("No sign-in needed")).toBeTruthy();
    expect(within(getRow("Linear")).getByText("Off")).toBeTruthy();
    expect(toolSummary([])).toBe("0 tools");
    expect(toolSummary([{ name: "a" } as never])).toBe("1 tool");

    fireEvent.click(within(getRow("Tavily")).getByRole("button", { name: "Tavily" }));
    expect(where()).toBe("/plugins/mcp/r-tavily");
    expect(await screen.findByRole("heading", { level: 2, name: "Tavily" })).toBeTruthy();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    fireEvent.click(crumbs.getByRole("button", { name: "Connectors" }));
    expect(where()).toBe("/plugins");
  });

  it("put what needs you first, each with the button that settles it", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({
        servers: [
          tavily(),
          myTools({ health: "changed", pendingToolChange: { added: ["wipe"], removed: [], changed: [] } }),
          server({ id: "r-key", name: "Keyed", authType: "token", secret: NO_KEY }),
          server({ id: "r-new", name: "Fresh", health: "unknown" }),
        ],
      }),
    );
    renderPlugins("/plugins");
    const yours = await screen.findByRole("region", { name: "Your connectors" });
    expect(within(yours).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual(["My tools", "Keyed", "Fresh", "Tavily"]);
    expect(within(kindTabs().getByRole("tab", { name: /^Connectors/ })).getByRole("img", { name: "3 need you" })).toBeTruthy();
    expect(within(getRow("Keyed")).getByRole("button", { name: "Add key: Keyed" })).toBeTruthy();

    api.testMcpServer.mockResolvedValue({ ok: true, errorCode: null, transport: "streamable_http", tools: [], latencyMs: 80, authHint: null });
    fireEvent.click(within(getRow("Fresh")).getByRole("button", { name: "Test: Fresh" }));
    await waitFor(() => expect(api.testMcpServer).toHaveBeenCalledWith("u1", "r-new"));

    // A tool change is read before it is accepted: its button only opens the page.
    fireEvent.click(within(getRow("My tools")).getByRole("button", { name: "Review: My tools" }));
    expect(where()).toBe("/plugins/mcp/r-my-tools");
    expect(api.updateMcpServer).not.toHaveBeenCalled();
  });

  it("classify what a connector needs from you", () => {
    expect(serverAttention(tavily())).toBeNull();
    expect(serverAttention(myTools({ health: "changed" }))).toBe("review");
    expect(serverAttention(notion())).toBe("sign_in");
    expect(serverAttention(notion({ health: "ok", oauth: { state: "reconnect_needed" } }))).toBe("sign_in");
    expect(
      serverAttention(myTools({ secret: { state: "missing", hint: null, createdAt: null, lastUsedAt: null, usesToday: null } })),
    ).toBe("sign_in");
    expect(serverAttention(myTools({ health: "blocked" }))).toBe("blocked");
    expect(serverAttention(myTools({ health: "unknown" }))).toBe("untested");
    // An unreachable server keeps its tools and still joins runs: its row warns instead.
    expect(serverAttention(myTools({ health: "unreachable" }))).toBeNull();
  });

  it("turns a server off at once, and rolls it back with a toast when the write fails", async () => {
    let fail!: (error: Error) => void;
    api.updateMcpServer.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    renderPlugins("/plugins/mcp/r-my-tools");
    const toggle = await screen.findByRole("switch", { name: "My tools on in your chats" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { enabled: false }),
    );
    // Optimistic: off while the write runs, and no second write meanwhile.
    const off = screen.getByRole("switch", { name: "My tools on in your chats" });
    await waitFor(() => expect(off).toHaveAttribute("aria-checked", "false"));
    expect(off).toBeDisabled();

    await act(async () => fail(new Error("bridge down")));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "My tools on in your chats" })).toHaveAttribute("aria-checked", "true"),
    );
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not turn My tools off", variant: "destructive" }),
    );
  });

  it("keeps the saved switch state from the bridge's answer", async () => {
    api.updateMcpServer.mockResolvedValue(myTools({ enabled: false }));
    renderPlugins("/plugins/mcp/r-my-tools");
    fireEvent.click(await screen.findByRole("switch", { name: "My tools on in your chats" }));
    const off = screen.getByRole("switch", { name: "My tools on in your chats" });
    await waitFor(() => expect(off).not.toBeDisabled());
    expect(off).toHaveAttribute("aria-checked", "false");
  });

  it("says when the list can't load, and tries again", async () => {
    api.getMcpServers.mockRejectedValue(new Error("boom"));
    renderPlugins("/plugins");
    expect(await screen.findByText("Couldn't load the connectors.")).toBeTruthy();
    expect(screen.queryByText("boom")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    await waitFor(() => expect(api.getMcpServers).toHaveBeenCalledTimes(2));
  });

  it("keeps the good rows of a list with a bad one", () => {
    const parsed = McpServersResponseWireSchema.parse({
      servers: [
        {
          id: "r-x",
          name: "",
          kind: "weird",
          tools: [{ name: "n", read_only: "no" }, { name: 1 }],
          secret: { state: "saved", hint: "abcd" },
          disabled_tools: ["n", 2],
          last_latency_ms: -1,
        },
        { name: "no id" },
      ],
      catalogue: [{ id: "github", auth_type: "oauth", tools_preview: [{ name: "search" }, {}] }, {}],
    });
    expect(parsed.servers).toHaveLength(1);
    expect(parsed.servers[0].kind).toBe("remote");
    // Unknown access reads as the cautious one.
    expect(parsed.servers[0].tools).toEqual([
      { name: "n", description: "", read_only: false, destructive: true, rule: null },
    ]);
    expect(parsed.servers[0].last_latency_ms).toBeNull();
    expect(parsed.catalogue).toHaveLength(1);
    expect(parsed.catalogue[0].tools_preview.map((tool) => tool.name)).toEqual(["search"]);
    expect(parsed.secrets_window).toBe(false);
  });

  it("knows no built-in servers: an old bridge's builtin kind reads as a user's own", () => {
    const parsed = McpServersResponseWireSchema.parse({
      servers: [{ id: "tavily", kind: "builtin" }],
      catalogue: [{ id: "tavily", kind: "builtin" }],
    });
    expect(parsed.servers[0].kind).toBe("remote");
    expect(parsed.catalogue[0].kind).toBe("vendor_remote");
    expect(parsed.servers[0].disabled_tools).toEqual([]);
    expect(parsed.catalogue[0].tools_preview).toEqual([]);
  });
});

describe("a connector's page", () => {
  it("tests a connector from its menu and says what it found", async () => {
    api.testMcpServer.mockResolvedValue({ ok: true, errorCode: null, transport: "streamable_http", tools: [], latencyMs: 80, authHint: null });
    renderPlugins("/plugins/mcp/r-my-tools");
    fireEvent.click(within(await openMenu("My tools")).getByRole("menuitem", { name: "Test connection" }));
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", { name: "Connectors" })).toBeTruthy();
    await waitFor(() => expect(api.testMcpServer).toHaveBeenCalledWith("u1", "r-my-tools"));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "My tools answered", description: "It lists no tools." }),
      ),
    );
  });

  it("offers no Trusted switch: trust plays no part in approvals", async () => {
    renderPlugins("/plugins/mcp/r-my-tools");
    const menu = await openMenu("My tools");
    expect(within(menu).getByRole("menuitem", { name: "Edit" })).toBeInTheDocument();
    expect(within(menu).queryByRole("menuitemcheckbox")).toBeNull();
    expect(within(menu).queryByText(/Trusted/)).toBeNull();
  });

  it("switches one tool off for every agent, sending the whole off-list", async () => {
    api.updateMcpServer.mockImplementation(async (_u: string, _id: string, body: { disabledTools: string[] }) =>
      myTools({ disabledTools: body.disabledTools }),
    );
    renderPlugins("/plugins/mcp/r-my-tools");
    const tools = await screen.findByRole("group", { name: "My tools tools" });
    // What changes something is apart from what only reads.
    expect(within(within(tools).getByRole("region", { name: "Changes" })).getByRole("switch", { name: "delete_all on for agents" })).toBeTruthy();
    fireEvent.click(within(tools).getByRole("switch", { name: "delete_all on for agents" }));
    await waitFor(() =>
      expect(within(tools).getByRole("switch", { name: "delete_all on for agents" })).toHaveAttribute("aria-checked", "false"),
    );
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { disabledTools: ["delete_all"] }),
    );
    expect(await screen.findByText(/1 tool is switched off/)).toBeTruthy();
  });

  it("puts a tool back when its write fails", async () => {
    api.updateMcpServer.mockRejectedValue(new Error("nope"));
    renderPlugins("/plugins/mcp/r-my-tools");
    const tools = await screen.findByRole("group", { name: "My tools tools" });
    fireEvent.click(within(tools).getByRole("switch", { name: "lookup on for agents" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not change My tools's tools" })),
    );
    expect(within(tools).getByRole("switch", { name: "lookup on for agents" })).toHaveAttribute("aria-checked", "true");
  });

  it("holds the tools while a change waits, and accepts the change", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({
        servers: [
          myTools({
            health: "changed",
            pendingToolChange: { added: ["wipe"], removed: [], changed: ["lookup"] },
          }),
        ],
      }),
    );
    api.updateMcpServer.mockResolvedValue(myTools());
    renderPlugins("/plugins/mcp/r-my-tools");
    const banner = await screen.findByRole("region", { name: "Tools changed" });
    expect(within(banner).getByText("wipe")).toBeTruthy();
    expect(screen.getByText("On hold until you review the change above.")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "lookup on for agents" })).toBeNull();
    fireEvent.click(within(banner).getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { acceptToolChange: true }),
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "Tools changed" })).toBeNull());
  });

  it("asks before removing one, then leaves its page", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ secretsWindow: true }));
    api.deleteMcpServer.mockImplementation(async () => {
      const list = mcpList({ secretsWindow: true });
      api.getMcpServers.mockResolvedValue({
        ...list,
        servers: list.servers.filter((row) => row.id !== "r-my-tools"),
      });
    });
    renderPlugins("/plugins/mcp/r-my-tools");
    fireEvent.click(within(await openMenu("My tools")).getByRole("menuitem", { name: "Remove" }));
    const confirm = await screen.findByRole("dialog", { name: "Remove My tools?" });
    expect(api.deleteMcpServer).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.deleteMcpServer).toHaveBeenCalledWith("u1", "r-my-tools"));
    await waitFor(() => expect(where()).toBe("/plugins"));
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "My tools removed" }));
  });

  it("shows one not added yet with its Add, and the tools it lists", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({
        catalogue: [
          {
            ...mcpList().catalogue.find((entry) => entry.id === "weather")!,
            toolsPreview: [{ name: "forecast", description: "Seven days.", readOnly: true, destructive: false }],
          },
        ],
      }),
    );
    renderPlugins("/plugins/mcp/weather");
    expect(await screen.findByRole("heading", { level: 2, name: "Weather" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", { name: "Connectors" })).toBeTruthy();
    const tools = screen.getByRole("group", { name: "Weather tools" });
    expect(within(tools).getByText("forecast")).toBeTruthy();
    // Not added: no switch to turn a tool off yet.
    expect(within(tools).queryByRole("switch")).toBeNull();
  });

  it("says when a page's connector is gone", async () => {
    renderPlugins("/plugins/mcp/nope");
    expect(await screen.findByText("This connector isn't here")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Back to Plugins" }).at(-1) as HTMLElement);
    expect(where()).toBe("/plugins");
  });
});

describe("Browse", () => {
  it("opens a connector's page from its row, and comes back to the list", async () => {
    renderPlugins("/plugins");
    const row = await findRow("GitHub");
    fireEvent.click(within(row).getByRole("button", { name: "GitHub" }));
    expect(where()).toBe("/plugins/mcp/github");
    expect(await screen.findByRole("heading", { level: 2, name: "GitHub" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to Plugins" }));
    expect(where()).toBe("/plugins");
  });

  it("keeps the search in the URL, and offers ways out when nothing matches", async () => {
    renderPlugins("/plugins");
    await findRow("GitHub");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search plugins" }), { target: { value: "zzz" } });
    await waitFor(() => expect(where()).toBe("/plugins?q=zzz"));
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add your own by URL" })).toBeTruthy();
    // The field has a clear button of its own; this is the one under the message.
    fireEvent.click(screen.getAllByRole("button", { name: "Clear search" }).at(-1)!);
    await waitFor(() => expect(where()).toBe("/plugins"));
    expect(getRow("GitHub")).toBeTruthy();
  });
});

describe("an agent's Skills tab", () => {
  const pool: UserSkill[] = [
    { name: "pdf-tools", type: "remote", description: "Work with PDFs." } as UserSkill,
    { name: "my-notes", type: "custom", description: "My notes." } as UserSkill,
  ];

  // Stable across renders, as the shell's toast is: the hook's callbacks depend on it.
  const notify = vi.fn();

  function Harness() {
    const skills = useSkills({
      userId: "u1",
      toast: notify,
      initialPool: pool,
      authResolved: true,
    });
    return (
      <AgentSkills
        agentId="a1"
        agentName="Researcher"
        mySkills={skills.mySkills}
        assignments={{
          selections: skills.selections,
          ensureLoaded: skills.ensureLoaded,
          isLoading: skills.isLoading,
          toggleSkill: skills.toggleSkill,
          isToggling: skills.isToggling,
        }}
        pluginsHref="/plugins"
      />
    );
  }

  it("loads the agent's skills and assigns one with its switch", async () => {
    api.getMySkills.mockResolvedValue(pool);
    api.getUserAgentSkills.mockResolvedValue(["my-notes"]);
    api.enableUserAgentSkill.mockResolvedValue(undefined);
    render(
      <MemoryRouter>
        <Harness />
      </MemoryRouter>,
    );
    const pdf = await screen.findByRole("switch", { name: "Enable pdf-tools for Researcher" });
    expect(api.getUserAgentSkills).toHaveBeenCalledWith("u1", "a1");
    expect(screen.getByRole("switch", { name: "Disable my-notes for Researcher" })).toHaveAttribute("aria-checked", "true");
    expect(pdf).toHaveAttribute("aria-checked", "false");
    fireEvent.click(pdf);
    expect(api.enableUserAgentSkill).toHaveBeenCalledWith("u1", "a1", "pdf-tools");
    await waitFor(() => expect(pdf).toHaveAttribute("aria-checked", "true"));
    expect(screen.queryByText(/skills on\./)).toBeNull();
  });

  it("with nothing installed, links to the skill catalogue", () => {
    render(
      <MemoryRouter>
        <AgentSkills
          agentId="a1"
          agentName="Researcher"
          mySkills={[]}
          assignments={{
            selections: {},
            ensureLoaded: vi.fn(async () => {}),
            isLoading: () => false,
            toggleSkill: vi.fn(async () => {}),
            isToggling: () => false,
          }}
          pluginsHref={pluginsPath("skill")}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("No skills installed yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: /browse skills in plugins/i })).toHaveAttribute(
      "href",
      "/plugins?kind=skill",
    );
  });

  it("is a section of an agent's page", () => {
    expect(DETAIL_SECTIONS).toContain("skills");
  });
});

describe("the Tools tab and Plugins", () => {
  const tool = (over: Partial<AgentToolRow> & { key: string }): AgentToolRow => ({
    name: over.key.split("/").pop() ?? over.key,
    description: "",
    category: "read",
    kind: "mcp",
    group: over.key.split("/")[0] ?? "mcp",
    declared: true,
    available: true,
    unavailableReason: null,
    enabled: true,
    approval: false,
    approvalLocked: false,
    serverInstalled: true,
    ...over,
  });

  it("says a connector the agent lists is not in your Plugins, and links to install more", () => {
    render(
      <TooltipProvider>
        <MemoryRouter>
          <ToolList
            tools={[
              tool({ key: "arxiv/search_papers", serverInstalled: false }),
              tool({ key: "tavily/search" }),
            ]}
            onToggle={vi.fn()}
            pluginsHref={pluginsPath()}
          />
        </MemoryRouter>
      </TooltipProvider>,
    );
    // Each connector is its own card; only the one the agent lists without your Plugins says so.
    expect(screen.getByText("1 of 1 on · not in your Plugins, this agent lists it")).toBeTruthy();
    expect(screen.getByText("1 of 1 on")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Plugins" })[0]).toHaveAttribute("href", "/plugins");
  });

  it("reads serverInstalled from the bridge, and null from an older one", () => {
    const base = { key: "k", name: "n", enabled: true };
    expect(AgentToolRowSchema.parse({ ...base, serverInstalled: false }).serverInstalled).toBe(
      false,
    );
    expect(AgentToolRowSchema.parse(base).serverInstalled).toBeNull();
  });
});

describe("old Settings tab ids", () => {
  it("are no longer Settings sections", () => {
    const ids = NAV_ITEMS.map((item) => item.id);
    for (const id of ["skills", "mcp", "plugins"]) {
      expect(ids).not.toContain(id);
      expect(resolveSettingsTab(id)).toBe("general");
    }
    expect(pluginsKindForSettingsTab("skills")).toBe("skill");
    expect(pluginsKindForSettingsTab("mcp")).toBe("connector");
    expect(pluginsKindForSettingsTab("plugins")).toBe("connector");
    expect(pluginsKindForSettingsTab("usage")).toBeNull();
    expect(pluginsKindForSettingsTab("constructor")).toBeNull();
  });

  it("open the Plugins page instead of the panel", () => {
    const setActiveProfileTab = vi.fn();
    const openPluginsPage = vi.fn();
    const { result } = renderHook(() =>
      useSettingsPanels({ setActiveProfileTab, requestPersist: vi.fn(), openPluginsPage }),
    );
    act(() => result.current.openProfilePanel("skills"));
    act(() => result.current.openProfilePanel("mcp"));
    act(() => result.current.openProfilePanel("plugins"));
    expect(openPluginsPage.mock.calls).toEqual([["skill"], ["connector"], ["connector"]]);
    expect(setActiveProfileTab).not.toHaveBeenCalled();
    expect(result.current.showUserProfile).toBe(false);

    act(() => result.current.openProfilePanel("usage"));
    expect(setActiveProfileTab).toHaveBeenCalledWith("usage");
    expect(result.current.showUserProfile).toBe(true);
  });
});
