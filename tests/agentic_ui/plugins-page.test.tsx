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
 * The Plugins page (plan 39): Skills, MCP servers and Connectors in one place,
 * the open tab in the URL; per-user MCP install / remove, optimistic with a
 * rollback; the calm "can't be reached" notice; an agent's Skills tab and the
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
import { countToolCategories } from "@/features/plugins/lib/mcpServers";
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

function renderPlugins(path: string) {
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
    expect(await screen.findByRole("button", { name: /platform skills/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: "MCP servers" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=mcp");
    expect(screen.getByRole("tab", { name: "MCP servers" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByRole("heading", { name: "Tavily" })).toBeTruthy();
    expect(screen.getByRole("tabpanel")).toHaveAttribute("aria-labelledby", "plugins-tab-mcp");
  });

  it("opens the tab a link names, and Connectors is a coming-soon card", async () => {
    renderPlugins("/plugins?tab=connectors");
    expect(screen.getByRole("tab", { name: /connectors/i })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    expect(await screen.findByText("Not implemented yet")).toBeTruthy();
  });

  it("moves between tabs with the arrow keys", () => {
    renderPlugins("/plugins");
    const skillsTab = screen.getByRole("tab", { name: "Skills" });
    fireEvent.keyDown(skillsTab, { key: "ArrowRight" });
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=mcp");
    fireEvent.keyDown(screen.getByRole("tab", { name: "MCP servers" }), { key: "End" });
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=connectors");
  });

  it("opens each Skills inner page as its own history entry", async () => {
    const where = () => screen.getByTestId("where").textContent;
    renderPlugins("/plugins");
    fireEvent.click(await screen.findByRole("button", { name: /skill catalogue/i }));
    expect(where()).toBe("/plugins?view=catalogue");
    expect(await screen.findByRole("heading", { name: "Add from the catalogue" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    expect(where()).toBe("/plugins");
    expect(await screen.findByRole("button", { name: /my skills/i })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "browser forward" }));
    expect(where()).toBe("/plugins?view=catalogue");
    expect(await screen.findByRole("heading", { name: "Add from the catalogue" })).toBeTruthy();
  });

  it("steps back to the hub with the in-page Back, and stays in the app from a link", async () => {
    const where = () => screen.getByTestId("where").textContent;
    renderPlugins("/plugins");
    fireEvent.click(await screen.findByRole("button", { name: /my skills/i }));
    expect(where()).toBe("/plugins?view=mine");
    fireEvent.click(await screen.findByRole("button", { name: "Skills" }));
    expect(where()).toBe("/plugins");
    // Back went back in history: Forward returns to the inner page.
    fireEvent.click(screen.getByRole("button", { name: "browser forward" }));
    expect(where()).toBe("/plugins?view=mine");
  });

  it("opens an inner page from a link, and its Back replaces it with the hub", async () => {
    renderPlugins("/plugins?view=platform");
    expect(await screen.findByRole("heading", { name: "Platform skills" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Skills" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins");
    expect(await screen.findByRole("button", { name: /skill catalogue/i })).toBeTruthy();
  });

  it("makes a tab switch a history entry too", async () => {
    renderPlugins("/plugins");
    fireEvent.click(screen.getByRole("tab", { name: "MCP servers" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins?tab=mcp");
    fireEvent.click(screen.getByRole("button", { name: "browser back" }));
    expect(screen.getByTestId("where").textContent).toBe("/plugins");
  });

  it("reads ?tab= safely and builds its links", () => {
    expect(parsePluginsTab("mcp")).toBe("mcp");
    expect(parsePluginsTab("nonsense")).toBe("skills");
    expect(parsePluginsTab(null)).toBe("skills");
    expect(pluginsPath("skills")).toBe("/plugins");
    expect(pluginsPath("mcp")).toBe("/plugins?tab=mcp");
    expect(parseSkillsView("catalogue")).toBe("global");
    expect(parseSkillsView("nonsense")).toBe("hub");
    expect(parseSkillsView(null)).toBe("hub");
  });
});

describe("MCP servers", () => {
  it("shows each server's tool count and Read / Change / Destructive counts, and its tools", async () => {
    withClient(<McpServersTab userId="u1" onBrowseSkills={vi.fn()} />);
    const card = (await screen.findByRole("heading", { name: "arXiv" })).closest(
      "li",
    ) as HTMLElement;
    expect(within(card).getByText("3 tools")).toBeTruthy();
    expect(within(card).getByText("Read 1")).toBeTruthy();
    expect(within(card).getByText("Change 1")).toBeTruthy();
    expect(within(card).getByText("Destructive 1")).toBeTruthy();
    expect(screen.getByText("1 of 2 installed.")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Show 3 tools" }));
    const list = within(card).getByRole("list", { name: "arXiv tools" });
    expect(within(list).getByText("delete_cache")).toBeTruthy();
    expect(countToolCategories(servers().servers[0].tools)).toEqual({
      read: 2,
      change: 0,
      destructive: 0,
    });
  });

  it("installs a server through the API and shows it installed", async () => {
    api.installMcpServer.mockResolvedValue(servers({ arxiv: true }));
    withClient(<McpServersTab userId="u1" onBrowseSkills={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Install arXiv" }));
    await waitFor(() => expect(api.installMcpServer).toHaveBeenCalledWith("u1", "arxiv"));
    expect(await screen.findByRole("button", { name: "Remove arXiv" })).toBeTruthy();
    expect(await screen.findByText("2 of 2 installed.")).toBeTruthy();
  });

  it("removes a server, and rolls the card back with a toast when the write fails", async () => {
    let fail!: (error: Error) => void;
    api.removeMcpServer.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    withClient(<McpServersTab userId="u1" onBrowseSkills={vi.fn()} />);
    fireEvent.click(await screen.findByRole("button", { name: "Remove Tavily" }));
    await waitFor(() => expect(api.removeMcpServer).toHaveBeenCalledWith("u1", "tavily"));
    // Optimistic: the card already reads as not installed while the write runs.
    await waitFor(() => expect(screen.getByText("0 of 2 installed.")).toBeTruthy());

    await act(async () => fail(new Error("gateway down")));
    expect(await screen.findByRole("button", { name: "Remove Tavily" })).toBeTruthy();
    expect(screen.getByText("1 of 2 installed.")).toBeTruthy();
    expect(toast).toHaveBeenCalledWith(
      expect.objectContaining({ title: "Could not remove Tavily", variant: "destructive" }),
    );
  });

  it("says calmly when the servers can't be reached", async () => {
    api.getMcpServers.mockResolvedValue({ available: false, servers: [] });
    withClient(<McpServersTab userId="u1" onBrowseSkills={vi.fn()} />);
    expect(await screen.findByText("MCP servers can't be reached right now")).toBeTruthy();
    expect(screen.queryByText(/could not load/i)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /check again/i }));
    await waitFor(() => expect(api.getMcpServers).toHaveBeenCalledTimes(2));
  });

  it("has an empty state that leads to Skills", async () => {
    api.getMcpServers.mockResolvedValue({ available: true, servers: [] });
    const onBrowseSkills = vi.fn();
    withClient(<McpServersTab userId="u1" onBrowseSkills={onBrowseSkills} />);
    fireEvent.click(await screen.findByRole("button", { name: "Browse skills" }));
    expect(onBrowseSkills).toHaveBeenCalled();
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
