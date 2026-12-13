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
 * The Plugins page (plans 39 and 51): two tabs, Browse and Installed, the
 * open tab in the URL; links made before plan 51 rewritten in place; the
 * builder and an MCP server's page as inner pages with a breadcrumb; your
 * skills on Installed (source chip, filter, a confirmed Remove); your MCP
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
  parsePluginsTab,
  parseSkillsView,
  pluginsPath,
} from "@/features/plugins/lib/routes";
import { serverAttention, toolSummary } from "@/features/plugins/lib/mcpServers";
import { useSkills } from "@/features/plugins/hooks/useSkills";
import { AgentSkills } from "@/features/agents/components/detail/AgentSkills";
import { ToolList } from "@/features/agents/components/detail/ToolList";
import { DETAIL_SECTIONS } from "@/features/agents/lib/routes";
import { useSettingsPanels } from "@/features/settings/hooks/useSettingsPanels";
import { pluginsTabForSettingsTab, resolveSettingsTab } from "@/features/settings/lib/settingsTabs";
import { NAV_ITEMS } from "@/features/settings/components/profile_parts/ProfileSidebar";
import { AgentToolRowSchema, McpServersResponseWireSchema } from "@/shared/lib/schemas";
import type { AgentToolRow, UserSkill } from "@/shared/lib/types";
import { mcpList, myTools, notion, server, tavily } from "./fixtures/mcpServers";
import { renderPluginsPage } from "./fixtures/pluginsPage";

const renderPlugins = (path: string, over: Record<string, unknown> = {}) => renderPluginsPage(path, ws, over);

const where = () => screen.getByTestId("where").textContent;
const pageTabs = () => within(screen.getByRole("tablist", { name: "Plugins" }));

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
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
  it("opens on Browse and keeps the chosen tab in the URL", async () => {
    renderPlugins("/plugins");
    expect(screen.getByRole("heading", { level: 1, name: "Plugins" })).toBeTruthy();
    expect(pageTabs().getAllByRole("tab").map((tab) => tab.textContent?.replace(/\d.*$/, ""))).toEqual([
      "Browse",
      "Installed",
    ]);
    expect(pageTabs().getByRole("tab", { name: "Browse" })).toHaveAttribute("aria-selected", "true");
    expect(await screen.findByRole("article", { name: "GitHub" })).toBeTruthy();

    fireEvent.click(pageTabs().getByRole("tab", { name: /^Installed/ }));
    expect(where()).toBe("/plugins?tab=installed");
    expect(pageTabs().getByRole("tab", { name: /^Installed/ })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "plugins-tab-installed");
  });

  it("counts what you added on the Installed tab, with a warning when any of it needs you", async () => {
    renderPlugins("/plugins");
    // Tavily, My tools and Notion; Notion still needs its sign-in.
    const installed = pageTabs().getByRole("tab", { name: /^Installed/ });
    await waitFor(() => expect(installed.textContent).toContain("3"));
    expect(within(installed).getByText(", 1 needs you")).toBeTruthy();
  });

  it("moves between tabs with the arrow keys, each switch a history entry", () => {
    renderPlugins("/plugins");
    fireEvent.keyDown(pageTabs().getByRole("tab", { name: "Browse" }), { key: "ArrowRight" });
    expect(where()).toBe("/plugins?tab=installed");
    fireEvent.keyDown(pageTabs().getByRole("tab", { name: /^Installed/ }), { key: "Home" });
    expect(where()).toBe("/plugins");
    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    expect(where()).toBe("/plugins?tab=installed");
  });

  it("sends a link made before plan 51 where its content lives now", async () => {
    renderPlugins("/plugins?tab=mcp&oauth=done");
    await waitFor(() => expect(where()).toBe("/plugins?tab=installed"));
    // The sign-in's return was read there, then taken out of the URL.
    expect(pageTabs().getByRole("tab", { name: /^Installed/ })).toHaveAttribute("aria-selected", "true");
    expect(legacyRedirect(new URLSearchParams("tab=skills"))?.toString()).toBe("tab=installed");
    expect(legacyRedirect(new URLSearchParams("view=catalogue"))?.toString()).toBe("kind=skill");
    expect(legacyRedirect(new URLSearchParams("tab=installed"))).toBeNull();
    expect(legacyRedirect(new URLSearchParams("tab=connectors"))).toBeNull();
  });

  it("opens the builder and the New MCP server dialog from + New", async () => {
    renderPlugins("/plugins");
    fireEvent.keyDown(screen.getByRole("button", { name: "New" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "MCP server" }));
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    expect(within(dialog).getByRole("textbox", { name: /URL/i })).toBeTruthy();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New MCP server" })).toBeNull());
    expect(where()).toBe("/plugins");

    fireEvent.keyDown(screen.getByRole("button", { name: "New" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Skill" }));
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

  it("reads ?tab= and ?view= safely and builds its links", () => {
    expect(parsePluginsTab("installed")).toBe("installed");
    expect(parsePluginsTab("mcp")).toBe("browse");
    expect(parsePluginsTab("nonsense")).toBe("browse");
    expect(parsePluginsTab(null)).toBe("browse");
    expect(pluginsPath("browse")).toBe("/plugins");
    expect(pluginsPath("installed")).toBe("/plugins?tab=installed");
    expect(mcpServerPath("r-my tools")).toBe("/plugins/mcp/r-my%20tools");
    expect(parseSkillsView("create")).toBe("create");
    expect(parseSkillsView("catalogue")).toBe("list");
    expect(parseSkillsView(null)).toBe("list");
  });
});

describe("your skills on Installed", () => {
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

  it("lists each skill with its source and a filter", async () => {
    renderPlugins("/plugins?tab=installed", { mySkills: pool });
    const list = await screen.findByRole("list", { name: "Your skills" });
    const row = (name: string) => within(list).getByText(name).closest("li") as HTMLElement;
    expect(within(row("weekly-report")).getByText("Custom")).toBeTruthy();
    expect(within(row("claude-api")).getByText("Catalogue")).toBeTruthy();

    const filter = screen.getByRole("searchbox", { name: "Filter your skills" });
    fireEvent.change(filter, { target: { value: "weekly" } });
    await waitFor(() => expect(within(list).queryByText("claude-api")).toBeNull());
    fireEvent.change(filter, { target: { value: "zzz" } });
    expect(await within(list).findByText("No skills match “zzz”.")).toBeTruthy();
  });

  it("asks before removing a skill from the ⋯ menu", async () => {
    renderPlugins("/plugins?tab=installed", { mySkills: pool });
    const more = await screen.findByRole("button", { name: "More for weekly-report" });
    fireEvent.keyDown(more, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const dialog = await screen.findByRole("dialog", { name: "Remove weekly-report?" });
    const remove = ws.current.handleRemoveSkillFromPool as ReturnType<typeof vi.fn>;
    expect(remove).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(remove).toHaveBeenCalledWith("weekly-report"));
  });

  it("opens a row in place to show its provenance and files", async () => {
    renderPlugins("/plugins?tab=installed", { mySkills: pool });
    const list = await screen.findByRole("list", { name: "Your skills" });
    const toggle = within(list).getByText("claude-api").closest("button") as HTMLElement;
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(ws.current.ensureSkillDetail).toHaveBeenCalledWith("claude-api");
    expect(await within(list).findByText("anthropics/skills")).toBeTruthy();
    expect(within(list).getByText("e4bb5d9")).toBeTruthy();
    // The description unfolds in place: shown once, never a second copy below.
    expect(within(list).getAllByText(/Reference for the Claude API\./)).toHaveLength(1);
  });

  it("offers both ways to fill an empty skill list", async () => {
    renderPlugins("/plugins?tab=installed");
    expect(await screen.findByText("No skills yet.")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Your skills" });
    fireEvent.click(within(list).getByRole("button", { name: /new skill/i }));
    expect(where()).toBe("/plugins?view=create");
  });

  it("with nothing added at all, points to Browse", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [] }));
    renderPlugins("/plugins?tab=installed");
    expect(await screen.findByText("Nothing added yet")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Browse the catalogue" }));
    expect(where()).toBe("/plugins");
  });
});

describe("your MCP servers on Installed", () => {
  const rowOf = async (name: string) =>
    (await screen.findByText(name, { selector: "li span" })).closest("li") as HTMLElement;

  it("lists your servers with how many tools are on, and opens a server's page", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({ servers: [tavily({ disabledTools: ["extract"] }), myTools(), notion()] }),
    );
    renderPlugins("/plugins?tab=installed");
    const tavilyRow = await rowOf("Tavily");
    expect(within(tavilyRow).getByText(/1 of 2 tools on/)).toBeTruthy();
    expect(toolSummary([])).toBe("0 tools");
    expect(toolSummary([{ name: "a" } as never])).toBe("1 tool");

    fireEvent.click(within(tavilyRow).getByRole("button", { name: /Tavily/ }));
    expect(where()).toBe("/plugins/mcp/r-tavily");
    expect(await screen.findByRole("heading", { level: 2, name: "Tavily" })).toBeTruthy();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs.getByRole("button", { name: "Installed" })).toBeTruthy();
    fireEvent.click(crumbs.getByRole("button", { name: "Installed" }));
    expect(where()).toBe("/plugins?tab=installed");
  });

  it("puts what needs you first, each with its one action", async () => {
    api.getMcpServers.mockResolvedValue(
      mcpList({
        servers: [
          myTools({ health: "changed", pendingToolChange: { added: ["wipe"], removed: [], changed: [] } }),
          notion(),
          server({ id: "r-new", name: "Fresh", health: "unknown" }),
          tavily(),
        ],
      }),
    );
    renderPlugins("/plugins?tab=installed");
    const needs = await screen.findByRole("region", { name: "Needs you" });
    expect(within(needs).getByText("3 need you")).toBeTruthy();
    expect(within(needs).getByRole("button", { name: /My tools.*Review/ })).toBeTruthy();
    expect(within(needs).getByRole("button", { name: /Notion.*Sign in/ })).toBeTruthy();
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
    renderPlugins("/plugins?tab=installed");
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
    renderPlugins("/plugins?tab=installed");
    fireEvent.click(await screen.findByRole("switch", { name: "My tools on for agents" }));
    const off = screen.getByRole("switch", { name: "My tools on for agents" });
    await waitFor(() => expect(off).not.toBeDisabled());
    expect(off).toHaveAttribute("aria-checked", "false");
    expect(within(await rowOf("My tools")).getByText("Off")).toBeTruthy();
  });

  it("says when the list can't load, and tries again", async () => {
    api.getMcpServers.mockRejectedValue(new Error("boom"));
    renderPlugins("/plugins?tab=installed");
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
      { name: "n", description: "", read_only: false, destructive: true },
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
    // Opened from a link, an added server reads as part of Installed.
    expect(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", { name: "Installed" })).toBeTruthy();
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
            ...mcpList().catalogue[3],
            toolsPreview: [{ name: "forecast", description: "Seven days.", readOnly: true, destructive: false }],
          },
        ],
      }),
    );
    renderPlugins("/plugins/mcp/weather");
    expect(await screen.findByRole("heading", { level: 2, name: "Weather" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
    // Opened from a link, a server not added reads as part of the catalogue.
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

describe("Browse", () => {
  it("opens a catalogue card's page from Browse, with Browse in the breadcrumb's history", async () => {
    renderPlugins("/plugins");
    const card = await screen.findByRole("article", { name: "GitHub" });
    fireEvent.click(within(card).getByRole("button", { name: "GitHub" }));
    expect(where()).toBe("/plugins/mcp/github");
    expect(await screen.findByRole("heading", { level: 2, name: "GitHub" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Back to Plugins" }));
    expect(where()).toBe("/plugins");
  });

  it("keeps the search and the group in the URL, and offers ways out when nothing matches", async () => {
    renderPlugins("/plugins");
    await screen.findByRole("article", { name: "GitHub" });
    fireEvent.change(screen.getByRole("searchbox", { name: "Search the catalogue" }), { target: { value: "zzz" } });
    await waitFor(() => expect(where()).toBe("/plugins?q=zzz"));
    expect(await screen.findByText("Nothing matches")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Create “zzz” as a skill" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Clear all" }));
    await waitFor(() => expect(where()).toBe("/plugins"));

    fireEvent.click(within(screen.getByRole("tablist", { name: "Browse by group" })).getByRole("tab", { name: "Work" }));
    await waitFor(() => expect(where()).toBe("/plugins?group=work"));
    expect(screen.getByRole("article", { name: "Notion" })).toBeTruthy();
    expect(screen.queryByRole("article", { name: "GitHub" })).toBeNull();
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
    expect(await screen.findByText("1 of 2 skills on.")).toBeTruthy();
    expect(api.getUserAgentSkills).toHaveBeenCalledWith("u1", "a1");
    const pdf = screen.getByRole("switch", { name: "Enable pdf-tools for Researcher" });
    expect(pdf).toHaveAttribute("aria-checked", "false");
    fireEvent.click(pdf);
    expect(api.enableUserAgentSkill).toHaveBeenCalledWith("u1", "a1", "pdf-tools");
    expect(await screen.findByText("2 of 2 skills on.")).toBeTruthy();
  });

  it("with nothing installed, links to Browse", () => {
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
          pluginsHref={pluginsPath("browse")}
        />
      </MemoryRouter>,
    );
    expect(screen.getByText("No skills installed yet")).toBeTruthy();
    expect(screen.getByRole("link", { name: /browse skills in plugins/i })).toHaveAttribute(
      "href",
      "/plugins",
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
      "/plugins?tab=installed",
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
    expect(pluginsTabForSettingsTab("skills")).toBe("installed");
    expect(pluginsTabForSettingsTab("mcp")).toBe("installed");
    expect(pluginsTabForSettingsTab("plugins")).toBe("browse");
    expect(pluginsTabForSettingsTab("usage")).toBeNull();
    expect(pluginsTabForSettingsTab("constructor")).toBeNull();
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
    expect(openPluginsPage.mock.calls).toEqual([["installed"], ["installed"], ["browse"]]);
    expect(setActiveProfileTab).not.toHaveBeenCalled();
    expect(result.current.showUserProfile).toBe(false);

    act(() => result.current.openProfilePanel("usage"));
    expect(setActiveProfileTab).toHaveBeenCalledWith("usage");
    expect(result.current.showUserProfile).toBe(true);
  });
});
