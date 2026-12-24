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
 * The Plugins page (plans 39 and 51, v4): one row of kind tabs, what is
 * installed marked in the list and a filter that stays on; older links rewritten in place; the
 * builder, an MCP server's page and a skill's page as inner pages with a
 * breadcrumb; your skills on Installed (each opening its page, which holds
 * the per-agent switches and a confirmed Remove); your MCP
 * servers there (what needs you first, a row that opens the server's page,
 * an on/off switch that is optimistic with a rollback); a server's page
 * (Test from the header, the ⋯ menu with a confirmed Remove and no Trusted
 * switch, the tool-change review, a switch per tool); an agent's Skills
 * tab, the Tools tab's "Not in your Plugins" line; and the old Settings tab
 * ids that now open this page.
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
import { parseFilter } from "@/features/plugins/lib/browse";
import { loadPluginsShow, savePluginsShow } from "@/features/plugins/lib/showStorage";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";
import { serverAttention, toolSummary } from "@/features/plugins/lib/mcpServers";
import { useSkills } from "@/features/plugins/hooks/useSkills";
import { AgentSkills } from "@/features/agents/components/detail/AgentSkills";
import { ToolList } from "@/features/agents/components/detail/ToolList";
import { DETAIL_SECTIONS } from "@/features/agents/lib/routes";
import { useSettingsPanels } from "@/features/settings/hooks/useSettingsPanels";
import { pluginsShowForSettingsTab, resolveSettingsTab } from "@/features/settings/lib/settingsTabs";
import { NAV_ITEMS } from "@/features/settings/components/profile_parts/ProfileSidebar";
import { AgentToolRowSchema, McpServersResponseWireSchema } from "@/shared/lib/schemas";
import type { AgentToolRow, UserSkill } from "@/shared/lib/types";
import { mcpList, myTools, notion, server, tavily } from "./fixtures/mcpServers";
import { findRow, getRow, queryRow, renderPluginsPage } from "./fixtures/pluginsPage";

const renderPlugins = (path: string, over: Record<string, unknown> = {}) => renderPluginsPage(path, ws, over);

const where = () => screen.getByTestId("where").textContent;
const kindTabs = () => within(screen.getByRole("tablist", { name: "Kind" }));
/** Pick a row of the Filter menu ("Installed", "All", "An API key"). */
async function pickFilter(name: string | RegExp) {
  fireEvent.keyDown(screen.getByRole("button", { name: /^Filter/ }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name }));
}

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
  it("has one row of kind tabs, and keeps the chosen kind in the URL", async () => {
    renderPlugins("/plugins");
    expect(screen.getByRole("heading", { level: 1, name: "Plugins" })).toBeTruthy();
    expect(screen.getAllByRole("tablist")).toHaveLength(1);
    expect(kindTabs().getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["MCP servers", "Skills", "Connectors"]);
    expect(await findRow("GitHub")).toBeTruthy();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "plugins-tab-mcp");

    fireEvent.keyDown(kindTabs().getByRole("tab", { name: /^MCP servers/ }), { key: "ArrowRight" });
    expect(where()).toBe("/plugins?kind=skill");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "plugins-tab-skill");
    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    expect(where()).toBe("/plugins");
  });

  it("with everything shown, marks what is installed and lists the servers added by URL first", async () => {
    renderPlugins("/plugins");
    expect(within(await findRow("GitHub")).queryByText("Installed")).toBeNull();
    expect(within(getRow("GitHub")).getByRole("button", { name: "Add GitHub" })).toBeTruthy();
    const own = screen.getByRole("region", { name: "Added by you" });
    expect(within(own).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual(["Tavily", "My tools"]);
    expect(within(own).getAllByText("Installed")).toHaveLength(2);
    expect(within(own).queryByRole("switch")).toBeNull();
  });

  it("says in one line that an installed server needs you, and Show filters to it", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [tavily(), myTools({ health: "unknown" })] }));
    renderPlugins("/plugins");
    const line = await screen.findByRole("button", { name: /1 needs you · My tools/ });
    expect(within(kindTabs().getByRole("tab", { name: /^MCP servers/ })).getByRole("img", { name: "1 needs you" })).toBeTruthy();
    fireEvent.click(line);
    expect(where()).toBe("/plugins?show=installed");
    expect(await screen.findByRole("region", { name: "Needs you" })).toBeTruthy();
  });

  it("filters to what is installed, and keeps the filter across kinds, inner pages and visits", async () => {
    const first = renderPlugins("/plugins");
    await findRow("GitHub");
    await pickFilter(/^Installed/);
    expect(where()).toBe("/plugins?show=installed");
    expect(queryRow("GitHub")).toBeNull();
    // Drawn like the full list, so no row carries a switch: those are on the server's page.
    expect(within(getRow("My tools")).queryByRole("switch")).toBeNull();
    expect(kindTabs().getByRole("tab", { name: /^MCP servers/ }).textContent).toContain("2");
    expect(screen.getByText("2 installed")).toBeTruthy();

    fireEvent.click(kindTabs().getByRole("tab", { name: /^Skills/ }));
    expect(where()).toBe("/plugins?show=installed&kind=skill");
    fireEvent.click(kindTabs().getByRole("tab", { name: /^MCP servers/ }));
    fireEvent.click(within(getRow("My tools")).getByRole("button", { name: "My tools" }));
    fireEvent.click(await screen.findByRole("button", { name: "Back to Plugins" }));
    expect(where()).toBe("/plugins?show=installed");

    // The next visit, from the sidebar: still on. Taken off, it stays off.
    first.unmount();
    const second = renderPlugins("/plugins");
    await waitFor(() => expect(getRow("My tools")).toBeTruthy());
    expect(queryRow("GitHub")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all" }));
    expect(await findRow("GitHub")).toBeTruthy();
    expect(where()).toBe("/plugins");
    second.unmount();
    renderPlugins("/plugins");
    expect(await findRow("GitHub")).toBeTruthy();
  });

  it("shows only what is not installed", async () => {
    renderPlugins("/plugins");
    await findRow("GitHub");
    await pickFilter(/^Not installed/);
    expect(where()).toBe("/plugins?show=new");
    expect(getRow("GitHub")).toBeTruthy();
    expect(queryRow("My tools")).toBeNull();
  });

  it("searches inside the installed ones without leaving the filter", async () => {
    renderPlugins("/plugins?show=installed");
    await findRow("Tavily");
    const search = screen.getByRole("searchbox", { name: "Search plugins" });
    fireEvent.change(search, { target: { value: "my to" } });
    expect(where()).toBe("/plugins?show=installed&q=my+to");
    expect(getRow("My tools")).toBeTruthy();
    expect(queryRow("Tavily")).toBeNull();
    fireEvent.change(search, { target: { value: "zzz" } });
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    expect(where()).toBe("/plugins?show=installed");
    expect(getRow("Tavily")).toBeTruthy();
  });

  it("a link that says what it shows wins over the remembered filter, and leaves it as it was", async () => {
    savePluginsShow("installed");
    renderPlugins(pluginsPath("all"));
    expect(await findRow("GitHub")).toBeTruthy();
    await pickFilter(/^An API key/);
    expect(where()).toBe("/plugins?show=all&need=key");
    expect(loadPluginsShow()).toBe("installed");
  });

  it("sends an older link where its content lives now", async () => {
    renderPlugins("/plugins?tab=mcp&oauth=done");
    await waitFor(() => expect(where()).toBe("/plugins?show=installed"));
    const redirect = (query: string) => legacyRedirect(new URLSearchParams(query))?.toString();
    expect(redirect("tab=skills")).toBe("show=installed");
    // The bridge's sign-in returns still say `tab=installed`.
    expect(redirect("tab=installed&reauth=done")).toBe("reauth=done&show=installed");
    expect(redirect("hide=1&need=key")).toBe("need=key&show=new");
    expect(redirect("view=catalogue")).toBe("kind=skill&show=all");
    expect(redirect("tab=browse")).toBe("");
    expect(redirect("show=installed")).toBeUndefined();
  });

  it("opens the builder and the New MCP server dialog from + New", async () => {
    renderPlugins("/plugins");
    fireEvent.keyDown(screen.getByRole("button", { name: "Add" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "MCP server by URL" }));
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    expect(within(dialog).getByRole("textbox", { name: /URL/i })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New MCP server" })).toBeNull());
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

  it("reads ?show= and ?view= safely and builds its links", () => {
    expect(parseFilter(new URLSearchParams("show=installed")).show).toBe("installed");
    expect(parseFilter(new URLSearchParams("show=nonsense")).show).toBe("all");
    expect(parseFilter(new URLSearchParams(""), "new").show).toBe("new");
    expect(pluginsPath()).toBe("/plugins");
    expect(pluginsPath("all")).toBe("/plugins?show=all");
    expect(pluginsPath("installed", "skill")).toBe("/plugins?show=installed&kind=skill");
    expect(mcpServerPath("r-my tools")).toBe("/plugins/mcp/r-my%20tools");
    expect(parseSkillsView("create")).toBe("create");
    expect(parseSkillsView("catalogue")).toBe("list");
    expect(parseSkillsView(null)).toBe("list");
  });
});

describe("your skills, filtered to Installed", () => {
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
      description: "TRIGGER — read BEFORE you answer. Reference for the Claude API.",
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

  it("lists each skill with where it came from, under the Skills kind tab", async () => {
    renderPlugins("/plugins?show=installed&kind=skill", { mySkills: pool });
    const list = await screen.findByRole("list", { name: "Your skills" });
    expect(within(getRow("weekly-report")).getByText("Custom")).toBeTruthy();
    expect(within(getRow("claude-api")).getByText("anthropics/skills · dev")).toBeTruthy();
    expect(within(list).getAllByRole("article")).toHaveLength(2);
    expect(within(screen.getByRole("tab", { name: /^Skills/ })).getByText("2")).toBeTruthy();
  });

  it("opens a skill's page from its row, and its breadcrumb returns to the filtered list", async () => {
    renderPlugins("/plugins?show=installed&kind=skill", { mySkills: pool });
    fireEvent.click(within(await findRow("claude-api")).getByRole("button", { name: "claude-api" }));
    expect(where()).toBe("/plugins/skill/claude-api");
    expect(await screen.findByRole("heading", { level: 2, name: "claude-api" })).toBeTruthy();
    expect(ws.current.ensureSkillDetail).toHaveBeenCalledWith("claude-api");
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    fireEvent.click(crumbs.getByRole("button", { name: "Skills" }));
    expect(where()).toBe("/plugins?show=installed&kind=skill");
  });

  it("offers both ways to fill an empty skill list", async () => {
    renderPlugins("/plugins?show=installed&kind=skill");
    expect(await screen.findByText("No skills installed yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /new skill/i }));
    expect(where()).toBe("/plugins?view=create");
  });

  it("with no servers added, offers the full list of the same kind", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [] }));
    renderPlugins("/plugins?show=installed");
    expect(await screen.findByText("No MCP servers installed yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all MCP servers" }));
    expect(where()).toBe("/plugins");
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
    await waitFor(() => expect(where()).toBe("/plugins"));
  });

  it("says when a skill is not there", async () => {
    renderPlugins("/plugins/skill/gone");
    expect(await screen.findByText("This skill isn't here")).toBeTruthy();
    expect(skillPath("a b", "src")).toBe("/plugins/skill/a%20b?source=src");
  });
});

describe("your MCP servers, filtered to Installed", () => {
  const rowOf = (name: string) => findRow(name);

  it("says what each server is for, more only where there is more to say, and opens its page", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({
        servers: [tavily({ disabledTools: ["extract"] }), myTools(), server({ id: "github", kind: "catalogue", catalogueId: "github", name: "GitHub", enabled: false })],
      }),
    );
    renderPlugins("/plugins?show=installed");
    const tavilyRow = await rowOf("Tavily");
    expect(within(tavilyRow).getByText("1 of 2 tools")).toBeTruthy();
    // By its URL: no catalogue line, so its address. Every tool on, so no count.
    expect(within(getRow("My tools")).getByText("tools.example.com")).toBeTruthy();
    expect(within(getRow("My tools")).queryByText(/of \d+ tools?/)).toBeNull();
    expect(within(getRow("GitHub")).getByText("Repos, issues and pull requests")).toBeTruthy();
    expect(within(getRow("GitHub")).getByText("Off")).toBeTruthy();
    expect(toolSummary([])).toBe("0 tools");
    expect(toolSummary([{ name: "a" } as never])).toBe("1 tool");

    fireEvent.click(within(tavilyRow).getByRole("button", { name: "Tavily" }));
    expect(where()).toBe("/plugins/mcp/r-tavily");
    expect(await screen.findByRole("heading", { level: 2, name: "Tavily" })).toBeTruthy();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    fireEvent.click(crumbs.getByRole("button", { name: "MCP servers" }));
    expect(where()).toBe("/plugins?show=installed");
  });

  it("puts what needs you first, each with its one action", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({
        servers: [
          myTools({ health: "changed", pendingToolChange: { added: ["wipe"], removed: [], changed: [] } }),
          server({ id: "r-key", name: "Keyed", authType: "token", secret: { state: "missing", hint: null, createdAt: null, lastUsedAt: null, usesToday: null } }),
          server({ id: "r-new", name: "Fresh", health: "unknown" }),
          tavily(),
        ],
      }),
    );
    renderPlugins("/plugins?show=installed");
    const needs = await screen.findByRole("region", { name: "Needs you" });
    expect(within(needs).getByText("3 need you")).toBeTruthy();
    expect(within(needs).getByRole("button", { name: /My tools.*Review/ })).toBeTruthy();
    expect(within(needs).getByRole("button", { name: /Keyed.*Add key/ })).toBeTruthy();
    expect(within(needs).queryByText("Tavily")).toBeNull();

    api.testMcpServer.mockResolvedValue({ ok: true, errorCode: null, transport: "streamable_http", tools: [], latencyMs: 80, authHint: null });
    fireEvent.click(within(needs).getByRole("button", { name: /Fresh.*Test/ }));
    await waitFor(() => expect(api.testMcpServer).toHaveBeenCalledWith("u1", "r-new"));

    fireEvent.click(within(needs).getByRole("button", { name: /My tools.*Review/ }));
    expect(where()).toBe("/plugins/mcp/r-my-tools");
  });

  it("classifies what a server needs from you", () => {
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
    const toggle = await screen.findByRole("switch", { name: "My tools on for agents" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { enabled: false }),
    );
    // Optimistic: off while the write runs, and no second write meanwhile.
    const off = screen.getByRole("switch", { name: "My tools on for agents" });
    await waitFor(() => expect(off).toHaveAttribute("aria-checked", "false"));
    expect(off).toBeDisabled();

    await act(async () => fail(new Error("bridge down")));
    await waitFor(() =>
      expect(screen.getByRole("switch", { name: "My tools on for agents" })).toHaveAttribute("aria-checked", "true"),
    );
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not turn My tools off", variant: "destructive" }),
    );
  });

  it("keeps the saved switch state from the bridge's answer", async () => {
    api.updateMcpServer.mockResolvedValue(myTools({ enabled: false }));
    renderPlugins("/plugins/mcp/r-my-tools");
    fireEvent.click(await screen.findByRole("switch", { name: "My tools on for agents" }));
    const off = screen.getByRole("switch", { name: "My tools on for agents" });
    await waitFor(() => expect(off).not.toBeDisabled());
    expect(off).toHaveAttribute("aria-checked", "false");
  });

  it("says when the list can't load, and tries again", async () => {
    api.getMcpServers.mockRejectedValue(new Error("boom"));
    renderPlugins("/plugins?show=installed");
    expect(await screen.findByText("Couldn't load the MCP servers.")).toBeTruthy();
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

describe("an MCP server's page", () => {
  it("tests a server from its header and says what it found", async () => {
    api.testMcpServer.mockResolvedValue({ ok: true, errorCode: null, transport: "streamable_http", tools: [], latencyMs: 80, authHint: null });
    renderPlugins("/plugins/mcp/r-my-tools");
    fireEvent.click(await screen.findByRole("button", { name: "Test connection" }));
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", { name: "MCP servers" })).toBeTruthy();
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
    const tools = await screen.findByRole("list", { name: "My tools tools" });
    expect(within(tools).getByText("Changes data")).toBeTruthy();
    fireEvent.click(within(tools).getByRole("switch", { name: "delete_all on for agents" }));
    await waitFor(() =>
      expect(within(tools).getByRole("switch", { name: "delete_all on for agents" })).toHaveAttribute("aria-checked", "false"),
    );
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { disabledTools: ["delete_all"] }),
    );
    expect(await screen.findByText("1 of 2 on")).toBeTruthy();
  });

  it("puts a tool back when its write fails", async () => {
    api.updateMcpServer.mockRejectedValue(new Error("nope"));
    renderPlugins("/plugins/mcp/r-my-tools");
    const tools = await screen.findByRole("list", { name: "My tools tools" });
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
    expect(screen.getByText("On hold")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "lookup on for agents" })).toBeDisabled();
    fireEvent.click(within(banner).getByRole("button", { name: "Accept" }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { acceptToolChange: true }),
    );
    await waitFor(() => expect(screen.queryByRole("region", { name: "Tools changed" })).toBeNull());
  });

  it("asks before removing a server, then leaves its page", async () => {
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

  it("shows a catalogue server not added yet with its Add, and the tools it lists", async () => {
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
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", { name: "MCP servers" })).toBeTruthy();
    const tools = screen.getByRole("list", { name: "Weather tools" });
    expect(within(tools).getByText("forecast")).toBeTruthy();
    // Not added: no switch to turn a tool off yet.
    expect(within(tools).queryByRole("switch")).toBeNull();
  });

  it("says when a page's server is gone", async () => {
    renderPlugins("/plugins/mcp/nope");
    expect(await screen.findByText("This server isn't here")).toBeTruthy();
    fireEvent.click(screen.getAllByRole("button", { name: "Back to Plugins" }).at(-1) as HTMLElement);
    expect(where()).toBe("/plugins");
  });
});

describe("the full list", () => {
  it("leads the Skills tab with the skills you made, unless a search leaves them out", async () => {
    const made = { name: "weekly-report", type: "custom", description: "Notes into a report.", source_path: "", category: "", provenance: null } as UserSkill;
    renderPlugins("/plugins?kind=skill", { mySkills: [made, { ...made, name: "pdf", type: "remote" }] });
    const own = await screen.findByRole("region", { name: "Added by you" });
    expect(within(own).getAllByRole("article")).toHaveLength(1);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search plugins" }), { target: { value: "weekly" } });
    // It matched here, so the empty catalogue search shows no "Nothing matches".
    expect(within(screen.getByRole("region", { name: "Added by you" })).getByText("weekly-report")).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole("heading", { name: /^Results for/ })).toBeNull());
    expect(screen.queryByText("Nothing matches")).toBeNull();
    expect(kindTabs().getByRole("tab", { name: /^Skills/ }).textContent).toContain("1");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search plugins" }), { target: { value: "zzz" } });
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
  });

  it("opens a catalogue row's page, and comes back to the list", async () => {
    renderPlugins("/plugins");
    const card = await findRow("GitHub");
    fireEvent.click(within(card).getByRole("button", { name: "GitHub" }));
    expect(where()).toBe("/plugins/mcp/github");
    expect(await screen.findByRole("heading", { level: 2, name: "GitHub" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to Plugins" }));
    expect(where()).toBe("/plugins");
  });

  it("keeps the search and the section in the URL, and offers ways out when nothing matches", async () => {
    renderPlugins("/plugins");
    await findRow("GitHub");
    fireEvent.change(screen.getByRole("searchbox", { name: "Search plugins" }), { target: { value: "zzz" } });
    await waitFor(() => expect(where()).toBe("/plugins?q=zzz"));
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add a server by URL" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(where()).toBe("/plugins"));

    fireEvent.click(screen.getByRole("button", { name: "Developer tools" }));
    await waitFor(() => expect(where()).toBe("/plugins?section=dev"));
    expect(getRow("Weather")).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Added by you" })).toBeNull();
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
          pluginsHref={pluginsPath("all", "skill")}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("No skills installed yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: /browse skills in plugins/i })).toHaveAttribute(
      "href",
      "/plugins?show=all&kind=skill",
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

  it("says a server the agent lists is not in your Plugins, and links to install more", () => {
    render(
      <TooltipProvider>
        <MemoryRouter>
          <ToolList
            tools={[
              tool({ key: "arxiv/search_papers", serverInstalled: false }),
              tool({ key: "tavily/search" }),
            ]}
            onToggle={vi.fn()}
            pluginsHref={pluginsPath("installed")}
          />
        </MemoryRouter>
      </TooltipProvider>,
    );
    // Each server is its own card; only the one the agent lists without your Plugins says so.
    expect(screen.getByText("1 of 1 on · not in your Plugins, this agent lists it")).toBeTruthy();
    expect(screen.getByText("1 of 1 on")).toBeTruthy();
    expect(screen.getAllByRole("link", { name: "Plugins" })[0]).toHaveAttribute(
      "href",
      "/plugins?show=installed",
    );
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
    expect(pluginsShowForSettingsTab("skills")).toBe("installed");
    expect(pluginsShowForSettingsTab("mcp")).toBe("installed");
    expect(pluginsShowForSettingsTab("plugins")).toBe("all");
    expect(pluginsShowForSettingsTab("usage")).toBeNull();
    expect(pluginsShowForSettingsTab("constructor")).toBeNull();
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
    expect(openPluginsPage.mock.calls).toEqual([["installed"], ["installed"], ["all"]]);
    expect(setActiveProfileTab).not.toHaveBeenCalled();
    expect(result.current.showUserProfile).toBe(false);

    act(() => result.current.openProfilePanel("usage"));
    expect(setActiveProfileTab).toHaveBeenCalledWith("usage");
    expect(result.current.showUserProfile).toBe(true);
  });
});
