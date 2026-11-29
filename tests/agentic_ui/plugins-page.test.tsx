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
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import { SidebarProvider } from "@/shared/ui/sidebar";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

/**
 * The Plugins page (plan 39): Skills and MCP servers in one place, the open
 * tab in the URL; your skills listed straight away (source chip, filter, a
 * confirmed Remove); the catalogue and builder as inner pages the header
 * opens; per-user MCP install / remove, optimistic with a rollback; a server
 * row that opens in place and a Details sheet; the calm "can't be reached"
 * notice; an agent's Skills tab and the
 * Tools tab's "Not in your Plugins" line; and the old Settings tab ids that now
 * open this page.
 */

const { api, toast, ws } = vi.hoisted(() => ({
  api: {
    getMcpServers: vi.fn(),
    installMcpServer: vi.fn(),
    removeMcpServer: vi.fn(),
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

import PluginsView from "@/pages/PluginsView";
import McpServersTab from "@/features/plugins/components/McpServersTab";
import { pluginsPath, parsePluginsTab, parseSkillsView } from "@/features/plugins/lib/routes";
import { toolSummary } from "@/features/plugins/lib/mcpServers";
import { useSkills } from "@/features/plugins/hooks/useSkills";
import { AgentSkills } from "@/features/agents/components/detail/AgentSkills";
import { ToolList } from "@/features/agents/components/detail/ToolList";
import { DETAIL_SECTIONS } from "@/features/agents/lib/routes";
import { useSettingsPanels } from "@/features/settings/hooks/useSettingsPanels";
import { pluginsTabForSettingsTab, resolveSettingsTab } from "@/features/settings/lib/settingsTabs";
import { NAV_ITEMS } from "@/features/settings/components/profile_parts/ProfileSidebar";
import { AgentToolRowSchema, McpServersResponseSchema } from "@/shared/lib/schemas";
import type { AgentToolRow, McpServersResponse, UserSkill } from "@/shared/lib/types";

const servers = (over: Partial<Record<"tavily" | "arxiv", boolean>> = {}): McpServersResponse => ({
  available: true,
  servers: [
    {
      id: "tavily",
      name: "Tavily",
      description: "Web search and page extraction.",
      installed: over.tavily ?? true,
      tools: [
        {
          key: "tavily/search",
          name: "search",
          description: "Search the web. Returns ten results.",
          category: "read",
        },
        { key: "tavily/extract", name: "extract", description: "Read a page.", category: "read" },
      ],
    },
    {
      id: "arxiv",
      name: "arXiv",
      description: "Search and read papers.",
      installed: over.arxiv ?? false,
      tools: [
        { key: "arxiv/search_papers", name: "search_papers", description: "", category: "read" },
        { key: "arxiv/download", name: "download", description: "", category: "change" },
        {
          key: "arxiv/delete_cache",
          name: "delete_cache",
          description: "",
          category: "destructive",
        },
      ],
    },
  ],
});

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

function Where() {
  const location = useLocation();
  return <output data-testid="where">{location.pathname + location.search}</output>;
}

/** The browser's Back and Forward buttons, for a MemoryRouter. */
function BrowserButtons() {
  const navigate = useNavigate();
  return (
    <>
      <button type="button" onClick={() => navigate(-1)}>
        browser back
      </button>
      <button type="button" onClick={() => navigate(1)}>
        browser forward
      </button>
    </>
  );
}

function renderPlugins(path: string, over: Record<string, unknown> = {}) {
  ws.current = {
    reduceMotion: true,
    userId: "u1",
    mySkills: [],
    loadingMySkills: false,
    mySkillDetails: {},
    loadingSkillDetail: () => false,
    ensureSkillDetail: vi.fn(async () => {}),
    handleAddRemoteSkill: vi.fn(async () => true),
    handleCreateCustomSkill: vi.fn(async () => null),
    handleRemoveSkillFromPool: vi.fn(async () => {}),
    refreshMySkills: vi.fn(async () => {}),
    ...over,
  };
  return render(
    <QueryClientProvider client={newClient()}>
      <TooltipProvider>
        <SidebarProvider defaultOpen>
          <MemoryRouter initialEntries={[path]}>
            <Routes>
              <Route
                path="/plugins"
                element={
                  <>
                    <PluginsView />
                    <Where />
                    <BrowserButtons />
                  </>
                }
              />
            </Routes>
          </MemoryRouter>
        </SidebarProvider>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const withClient = (ui: ReactNode) =>
  render(<QueryClientProvider client={newClient()}>{ui}</QueryClientProvider>);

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
  api.getMcpServers.mockResolvedValue(servers());
});

describe("the Plugins page", () => {
  it("opens on Skills and keeps the chosen tab in the URL", async () => {
    renderPlugins("/plugins");
    expect(screen.getByRole("heading", { level: 1, name: "Plugins" })).toBeTruthy();
    const skillsTab = screen.getByRole("tab", { name: "Skills" });
    expect(skillsTab).toHaveAttribute("aria-selected", "true");
    // The list is the page: no hub of rows in front of it.
    expect(await screen.findByRole("heading", { name: "Your skills" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /platform skills/i })).toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "MCP servers" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=mcp");
    expect(screen.getByRole("tab", { name: "MCP servers" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByRole("button", { name: "Tavily" })).toBeTruthy();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "plugins-tab-mcp");
  });

  it("has no Connectors tab, and an old Connectors link opens Skills", () => {
    renderPlugins("/plugins?tab=connectors");
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Skills",
      "MCP servers",
    ]);
    expect(screen.getByRole("tab", { name: "Skills" })).toHaveAttribute("aria-selected", "true");
  });

  it("moves between tabs with the arrow keys", () => {
    renderPlugins("/plugins");
    const skillsTab = screen.getByRole("tab", { name: "Skills" });
    fireEvent.keyDown(skillsTab, { key: "ArrowRight" });
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=mcp");
    fireEvent.keyDown(screen.getByRole("tab", { name: "MCP servers" }), { key: "Home" });
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=skills");
  });

  it("opens the catalogue and the builder from the header, each as its own history entry", async () => {
    const where = () => screen.getByTestId("where").textContent;
    renderPlugins("/plugins");
    fireEvent.click(screen.getAllByRole("button", { name: "Browse catalogue" })[0]);
    expect(where()).toBe("/plugins?view=catalogue");
    expect(await screen.findByRole("heading", { name: "Add from the catalogue" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    expect(where()).toBe("/plugins");
    expect(await screen.findByRole("heading", { name: "Your skills" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "browser forward" }));
    expect(where()).toBe("/plugins?view=catalogue");
    expect(await screen.findByRole("heading", { name: "Add from the catalogue" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    fireEvent.click((await screen.findAllByRole("button", { name: "New skill" }))[0]);
    expect(where()).toBe("/plugins?view=create");
    expect(await screen.findByRole("heading", { name: "New skill" })).toBeTruthy();
  });

  it("gives the MCP tab its own action, New MCP server, which says it is coming soon", async () => {
    renderPlugins("/plugins?tab=mcp");
    expect(screen.queryByRole("button", { name: "Browse catalogue" })).toBeNull();
    expect(screen.queryByRole("button", { name: "New skill" })).toBeNull();
    fireEvent.click(screen.getAllByRole("button", { name: "New MCP server" })[0]);
    expect(await screen.findByRole("dialog", { name: "Coming soon" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "OK" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Coming soon" })).toBeNull());
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=mcp");
  });

  it("steps back to the list with the in-page Back, and stays in the app from a link", async () => {
    const where = () => screen.getByTestId("where").textContent;
    renderPlugins("/plugins");
    fireEvent.click(screen.getAllByRole("button", { name: "Browse catalogue" })[0]);
    expect(where()).toBe("/plugins?view=catalogue");
    fireEvent.click(await screen.findByRole("button", { name: "Skills" }));
    expect(where()).toBe("/plugins");
    // Back went back in history: Forward returns to the inner page.
    fireEvent.click(screen.getByRole("button", { name: "browser forward" }));
    expect(where()).toBe("/plugins?view=catalogue");
  });

  it("opens an inner page from a link, and its Back replaces it with the list", async () => {
    renderPlugins("/plugins?view=create");
    expect(await screen.findByRole("heading", { name: "New skill" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins");
    expect(await screen.findByRole("heading", { name: "Your skills" })).toBeTruthy();
  });

  it("makes a tab switch a history entry too", async () => {
    renderPlugins("/plugins");
    fireEvent.click(screen.getByRole("tab", { name: "MCP servers" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=mcp");
    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins");
  });

  it("reads ?tab= and ?view= safely and builds its links", () => {
    expect(parsePluginsTab("mcp")).toBe("mcp");
    expect(parsePluginsTab("connectors")).toBe("skills");
    expect(parsePluginsTab("nonsense")).toBe("skills");
    expect(parsePluginsTab(null)).toBe("skills");
    expect(pluginsPath("skills")).toBe("/plugins");
    expect(pluginsPath("mcp")).toBe("/plugins?tab=mcp");
    expect(parseSkillsView("catalogue")).toBe("global");
    expect(parseSkillsView("create")).toBe("create");
    // The old inner pages are parts of the list now.
    expect(parseSkillsView("mine")).toBe("list");
    expect(parseSkillsView("platform")).toBe("list");
    expect(parseSkillsView(null)).toBe("list");
  });
});

describe("your skills on the Skills tab", () => {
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

  it("lists each skill with its source, a count, and a filter", async () => {
    renderPlugins("/plugins", { mySkills: pool });
    const list = await screen.findByRole("list", { name: "Your skills" });
    expect(screen.getByText("2 added")).toBeTruthy();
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
    renderPlugins("/plugins", { mySkills: pool });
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
    renderPlugins("/plugins", { mySkills: pool });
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

  it("offers both ways to fill an empty list", async () => {
    renderPlugins("/plugins");
    expect(await screen.findByText("No skills yet.")).toBeTruthy();
    expect(screen.getByText("0 added")).toBeTruthy();
    const list = screen.getByRole("list", { name: "Your skills" });
    expect(within(list).getByRole("button", { name: /browse catalogue/i })).toBeTruthy();
    expect(within(list).getByRole("button", { name: /new skill/i })).toBeTruthy();
  });
});

describe("MCP servers", () => {
  const rowOf = async (name: string) =>
    (await screen.findByRole("button", { name })).closest("li") as HTMLElement;
  // The Installed chip stays in the row and fades: "shown" or "hidden".
  const installedChip = (row: HTMLElement) => within(row).getByText("Installed");
  const chipState = async (name: string) =>
    installedChip(await rowOf(name)).getAttribute("data-state");

  it("sums up each server's tools as a count, with nothing about approvals", async () => {
    withClient(<McpServersTab userId="u1" />);
    expect(within(await rowOf("arXiv")).getByText("3 tools")).toBeTruthy();
    const tavily = await rowOf("Tavily");
    expect(within(tavily).getByText("2 tools")).toBeTruthy();
    expect(installedChip(tavily)).toHaveAttribute("data-state", "shown");
    expect(await chipState("arXiv")).toBe("hidden");
    expect(installedChip(await rowOf("arXiv"))).toHaveAttribute("aria-hidden", "true");
    expect(screen.queryByText(/destructive|ask first|asks first|read-only/i)).toBeNull();
    expect(toolSummary([])).toBe("0 tools");
    expect(toolSummary([{ key: "a" } as never])).toBe("1 tool");
  });

  it("expands a row in place to list its tools, with no approval labels", async () => {
    withClient(<McpServersTab userId="u1" />);
    const toggle = await screen.findByRole("button", { name: "arXiv" });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("list", { name: "arXiv tools" })).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const list = screen.getByRole("list", { name: "arXiv tools" });
    expect(toggle.getAttribute("aria-controls")).toBe(list.closest("[id]")?.id);
    expect(within(list).getByText("search_papers")).toBeTruthy();
    expect(within(list).getByText("delete_cache")).toBeTruthy();
    expect(within(list).queryByText(/destructive|asks first|^read$/i)).toBeNull();

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    await waitFor(() => expect(screen.queryByRole("list", { name: "arXiv tools" })).toBeNull());
  });

  it("opens Details in a sheet with the tools and Install, and installs from it", async () => {
    api.installMcpServer.mockResolvedValue(servers({ arxiv: true }));
    withClient(<McpServersTab userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "arXiv details" }));
    const sheet = await screen.findByRole("dialog", { name: "arXiv" });
    expect(within(sheet).getByText("Search and read papers.")).toBeTruthy();
    expect(within(sheet).getByText(/Not installed · 3 tools/)).toBeTruthy();
    const tools = within(sheet).getByRole("list", { name: "arXiv tools" });
    expect(within(tools).getAllByRole("listitem")).toHaveLength(3);
    expect(within(tools).queryByText(/asks first/i)).toBeNull();

    fireEvent.click(within(sheet).getByRole("button", { name: "Install arXiv" }));
    await waitFor(() => expect(api.installMcpServer).toHaveBeenCalledWith("u1", "arxiv"));
    // The sheet reads the live list: it shows the install at once.
    expect(await within(sheet).findByText(/^Installed · 3 tools/)).toBeTruthy();
    expect(await within(sheet).findByRole("button", { name: "Remove arXiv" })).toBeTruthy();

    fireEvent.click(within(sheet).getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("installs a server through the API and shows it installed", async () => {
    api.installMcpServer.mockResolvedValue(servers({ arxiv: true }));
    withClient(<McpServersTab userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Install arXiv" }));
    await waitFor(() => expect(api.installMcpServer).toHaveBeenCalledWith("u1", "arxiv"));
    expect(await screen.findByRole("button", { name: "Remove arXiv" })).toBeTruthy();
    expect(await chipState("arXiv")).toBe("shown");
  });

  it("swaps Install / Remove in place: one button, one width, a spinner while saving", async () => {
    let land!: (value: McpServersResponse) => void;
    api.installMcpServer.mockReturnValue(new Promise((resolve) => (land = resolve)));
    withClient(<McpServersTab userId="u1" />);
    const button = await screen.findByRole("button", { name: "Install arXiv" });
    // Both labels and the spinner always share the pill, so its width never
    // changes; only the shown one is opaque.
    const layer = (text: string) => within(button).getByText(text);
    expect(layer("Install").className).toContain("opacity-100");
    expect(layer("Remove").className).toContain("opacity-0");
    expect(button.className).toContain("min-w-[5.75rem]");
    expect(button.className).toContain("bg-primary");

    fireEvent.click(button);
    // Saving: the same element, named for the write, keeping the Install look
    // with its label faded out under the spinner.
    const saving = await screen.findByRole("button", { name: "Installing arXiv" });
    expect(saving).toBe(button);
    expect(saving).toBeDisabled();
    expect(saving).toHaveAttribute("aria-busy", "true");
    expect(layer("Install").className).toContain("opacity-0");
    expect(saving.querySelector(".animate-spin")).toBeTruthy();
    expect(saving.className).toContain("bg-primary");

    await act(async () => land(servers({ arxiv: true })));
    const done = await screen.findByRole("button", { name: "Remove arXiv" });
    expect(done).toBe(button);
    expect(layer("Remove").className).toContain("opacity-100");
    expect(done.querySelector(".animate-spin")).toBeNull();
    expect(done.className).not.toContain("bg-primary");
  });

  it("removes a server, and rolls the row back with a toast when the write fails", async () => {
    let fail!: (error: Error) => void;
    api.removeMcpServer.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    withClient(<McpServersTab userId="u1" />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Tavily" }));
    await waitFor(() => expect(api.removeMcpServer).toHaveBeenCalledWith("u1", "tavily"));
    // Optimistic: the row already reads as not installed while the write runs.
    await waitFor(async () => expect(await chipState("Tavily")).toBe("hidden"));
    expect(screen.getByRole("button", { name: "Removing Tavily" })).toBeTruthy();

    await act(async () => fail(new Error("gateway down")));
    expect(await screen.findByRole("button", { name: "Remove Tavily" })).toBeTruthy();
    expect(await chipState("Tavily")).toBe("shown");
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not remove Tavily", variant: "destructive" }),
    );
  });

  it("says calmly when the servers can't be reached", async () => {
    api.getMcpServers.mockResolvedValue({ available: false, servers: [] });
    withClient(<McpServersTab userId="u1" />);
    expect(await screen.findByText("MCP servers can't be reached right now")).toBeTruthy();
    expect(screen.queryByText(/couldn't load/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /check again/i }));
    await waitFor(() => expect(api.getMcpServers).toHaveBeenCalledTimes(2));
  });

  it("has a plain empty state", async () => {
    api.getMcpServers.mockResolvedValue({ available: true, servers: [] });
    withClient(<McpServersTab userId="u1" />);
    expect(await screen.findByText("No servers here yet. An admin can add them.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("keeps the good rows of a list with a bad one", () => {
    const parsed = McpServersResponseSchema.parse({
      available: true,
      servers: [
        {
          id: "tavily",
          name: "",
          installed: true,
          tools: [{ key: "k", name: "n", category: "weird" }, { name: 1 }],
        },
        { name: "no id" },
      ],
    });
    expect(parsed.servers).toHaveLength(1);
    expect(parsed.servers[0].name).toBe("tavily");
    expect(parsed.servers[0].tools).toEqual([
      { key: "k", name: "n", description: "", category: "destructive" },
    ]);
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

  it("with nothing installed, links to Plugins → Skills", () => {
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
          pluginsHref={pluginsPath("skills")}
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
      <MemoryRouter>
        <ToolList
          tools={[
            tool({ key: "arxiv/search_papers", serverInstalled: false }),
            tool({ key: "tavily/search" }),
          ]}
          onToggle={vi.fn()}
          pluginsHref={pluginsPath("mcp")}
        />
      </MemoryRouter>,
    );
    // arxiv sorts first, so it is the open source.
    expect(
      screen.getByText("Not in your Plugins · loaded because this agent lists it"),
    ).toBeTruthy();
    fireEvent.click(
      within(screen.getByRole("navigation", { name: "Sources" })).getByText("tavily"),
    );
    expect(screen.queryByText(/not in your plugins/i)).toBeNull();
    expect(screen.getByText("MCP server · 1 of 1 on")).toBeTruthy();
    expect(screen.getByRole("link", { name: /install more servers in plugins/i })).toHaveAttribute(
      "href",
      "/plugins?tab=mcp",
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
    expect(pluginsTabForSettingsTab("skills")).toBe("skills");
    expect(pluginsTabForSettingsTab("mcp")).toBe("mcp");
    expect(pluginsTabForSettingsTab("plugins")).toBe("skills");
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
    expect(openPluginsPage.mock.calls).toEqual([["skills"], ["mcp"], ["skills"]]);
    expect(setActiveProfileTab).not.toHaveBeenCalled();
    expect(result.current.showUserProfile).toBe(false);

    act(() => result.current.openProfilePanel("usage"));
    expect(setActiveProfileTab).toHaveBeenCalledWith("usage");
    expect(result.current.showUserProfile).toBe(true);
  });
});
