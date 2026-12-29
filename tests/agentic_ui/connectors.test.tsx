// @vitest-environment happy-dom
import { act, fireEvent, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Connectors (plans 53 and 58): every service whose tools the agents use, in
 * one list whichever way it is let in. Pinned:
 * - the tab: what the user has on top, what needs them first, and never again
 *   in Browse under it;
 * - a connector's page: its tools before and after connecting, the access and
 *   the switches that hold for every agent, and a confirmed Disconnect;
 * - the chat's "+" menu: the same one switch per connector, rolled back when a
 *   save fails.
 */

const { api, toast, ws } = vi.hoisted(() => ({
  api: {
    getMcpServers: vi.fn(),
    getConnectorActivity: vi.fn(),
    addMcpServer: vi.fn(),
    startMcpOAuth: vi.fn(),
    updateMcpServer: vi.fn(),
    deleteMcpServer: vi.fn(),
    getPlatformSkills: vi.fn(),
    searchCatalogue: vi.fn(),
  },
  toast: vi.fn(),
  ws: { current: {} as Record<string, unknown> },
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({ toast, useToast: () => ({ toast, dismiss: vi.fn() }) }));
vi.mock("@/app/workspaceContext", () => ({ useChatWorkspaceContext: () => ws.current }));

import { useConnectorSwitches } from "@/features/chat/hooks/useConnectorSwitches";
import { composerMenuItems } from "@/features/chat/lib/composerMenu";
import { browseEntries, connectorSections, yourConnectors } from "@/features/plugins/lib/browse";
import { CATALOGUE_CATEGORIES } from "@/features/plugins/lib/mcpServers";
import { CONNECTOR_GROUPS } from "@/features/plugins/lib/groups";
import { isConnectorSetUp, signsInWithAccount } from "@/shared/lib/connectors";
import { i18n } from "@/shared/lib/i18n";
import type { ComposerMenuItem, McpCatalogueEntry, McpServer } from "@/shared/lib/types";
import { catalogueEntry, mcpList, myTools, notion, server, tavily, tool } from "./fixtures/mcpServers";
import { findRow, getRow, queryRow, renderPluginsPage } from "./fixtures/pluginsPage";

const connected = (over: Partial<McpServer> = {}) =>
  notion({ health: "ok", oauth: { state: "connected" }, tools: [tool("search"), tool("write")], ...over });
/** A connector with a reviewed profile: a choice of access, and our rule for each of its tools. */
const GMAIL_TOOLS = [
  tool("search_threads", { description: "Search your email.", rule: "read" }),
  // The server calls it a read; our rule wins.
  tool("create_draft", { description: "Write a draft.", readOnly: true, destructive: false, rule: "write" }),
  tool("send_message", { description: "Send an email.", rule: "guarded" }),
];
const gmailEntry = (over: Partial<McpCatalogueEntry> = {}) =>
  catalogueEntry({ id: "gmail", name: "Gmail", authType: "oauth", category: "comms", accessLevels: ["read", "write"], accessBySignIn: true, reviewed: true, toolsPreview: GMAIL_TOOLS, ...over });
const gmail = (access: "read" | "write", over: Partial<McpServer> = {}) =>
  connected({
    id: "gmail", catalogueId: "gmail", name: "Gmail",
    oauth: { state: "connected", account: "maria@example.com", access },
    tools: access === "read" ? GMAIL_TOOLS.slice(0, 1) : GMAIL_TOOLS, ...over,
  });
const linear = (over: Partial<McpServer> = {}) =>
  connected({ id: "linear", catalogueId: "linear", name: "Linear", url: "https://mcp.linear.app/mcp", ...over });

const renderPlugins = (path: string) => renderPluginsPage(path, ws);
const where = () => screen.getByTestId("where").textContent;

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  localStorage.clear();
  api.getPlatformSkills.mockResolvedValue([]);
  api.searchCatalogue.mockResolvedValue({ results: [], total: 0, limit: 6, offset: 0, remoteEnabled: true });
  api.getMcpServers.mockResolvedValue(mcpList({ servers: [tavily(), myTools(), connected()] }));
});

describe("what a connector is", () => {
  it("is every service, whichever way it is let in; only one signed in to has an account to disconnect", () => {
    expect(signsInWithAccount(connected())).toBe(true);
    expect(signsInWithAccount(tavily())).toBe(false);
    expect(signsInWithAccount(server({ id: "r-own", authType: "oauth" }))).toBe(false);
    const { servers, catalogue } = mcpList();
    // What needs the user is first, then their own order.
    expect(yourConnectors(servers, "").map((row) => row.id)).toEqual(["notion", "r-tavily", "r-my-tools"]);
    expect(browseEntries(catalogue).map((entry) => entry.id)).toEqual(["stripe", "github", "linear", "weather"]);
  });

  it("can be switched in the chat's menu once it is set up and no change waits for a review, on or off", () => {
    expect(isConnectorSetUp(connected())).toBe(true);
    expect(isConnectorSetUp(connected({ enabled: false }))).toBe(true);
    expect(isConnectorSetUp(tavily())).toBe(true);
    expect(isConnectorSetUp(notion())).toBe(false);
    expect(isConnectorSetUp(connected({ health: "changed" }))).toBe(false);
    const missing = { state: "missing", hint: null, createdAt: null, lastUsedAt: null, usesToday: null } as const;
    expect(isConnectorSetUp(myTools({ secret: missing }))).toBe(false);
  });

  it("folds every catalogue category into exactly one section", () => {
    for (const { kind } of CATALOGUE_CATEGORIES) {
      expect(CONNECTOR_GROUPS.filter((group) => group.categories.includes(kind))).toHaveLength(1);
    }
    expect(CATALOGUE_CATEGORIES).toHaveLength(15);
    const ids = connectorSections(browseEntries(mcpList().catalogue)).map((section) => section.id);
    expect(ids).toEqual(["popular", "dev", "business"]);
  });
});

describe("the Connectors tab", () => {
  it("has yours on top, each saying how it is let in, and never again in Browse", async () => {
    renderPlugins("/plugins");
    const yours = await screen.findByRole("region", { name: "Your connectors" });
    expect(within(yours).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual(["Tavily", "My tools", "Notion"]);
    expect(within(getRow("Notion")).getByText("Your account")).toBeTruthy();
    expect(within(getRow("My tools")).getByText("Added by you · tools.example.com")).toBeTruthy();
    // The switches are on each one's page.
    expect(within(yours).queryByRole("switch")).toBeNull();
    expect(screen.getAllByRole("article", { name: "Notion" })).toHaveLength(1);

    const popular = screen.getByRole("region", { name: "Most popular" });
    expect(within(popular).getByRole("button", { name: "Connect Stripe" })).toBeTruthy();
    expect(within(popular).getByRole("button", { name: "Add GitHub" })).toBeTruthy();
  });

  it("marks a sign-in that lapsed on the tab, and signs in again from the row", async () => {
    vi.stubGlobal("open", vi.fn(() => ({ location: { href: "" }, close: vi.fn(), closed: false, focus: vi.fn() })));
    api.startMcpOAuth.mockResolvedValue("https://api.notion.com/authorize?x=1");
    api.getMcpServers.mockResolvedValue(
      mcpList({ servers: [connected({ oauth: { state: "reconnect_needed" }, health: "auth_required" })], secretsWindow: true }),
    );
    renderPlugins("/plugins");
    const row = await findRow("Notion");
    expect(within(screen.getByRole("tab", { name: /^Connectors/ })).getByRole("img", { name: "1 needs you" })).toBeTruthy();
    expect(within(screen.getByRole("tab", { name: /^Skills/ })).queryByRole("img")).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Sign in: Notion" }));
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "notion", expect.objectContaining({ popup: true })));
  });

  it("finds a connector by a search, yours first, counted on its tab", async () => {
    renderPlugins("/plugins?q=payments");
    expect(await findRow("Stripe")).toBeTruthy();
    expect(queryRow("Notion")).toBeNull();
    expect(screen.getByRole("tab", { name: /^Connectors/ }).textContent).toContain("1");
    await waitFor(() => expect(screen.getByRole("tab", { name: /^Skills/ }).textContent).toContain("0"));
    fireEvent.change(screen.getByRole("searchbox", { name: "Search plugins" }), { target: { value: "notion" } });
    expect(within(screen.getByRole("region", { name: "Your connectors" })).getByRole("article", { name: "Notion" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: "Browse" })).toBeNull();
  });
});

describe("a connector's page", () => {
  it("switches the whole of it, and any one tool, for every agent", async () => {
    api.updateMcpServer.mockResolvedValue(connected({ disabledTools: ["write"] }));
    renderPlugins("/plugins/mcp/notion");
    expect(await screen.findByRole("heading", { level: 2, name: "Notion" })).toBeTruthy();
    const crumbs = within(screen.getByRole("navigation", { name: "Breadcrumb" }));
    expect(crumbs.getByRole("button", { name: "Connectors" })).toBeTruthy();
    const included = screen.getByRole("group", { name: "Notion tools" });
    expect(within(included).getAllByRole("listitem")).toHaveLength(2);
    // Nobody reviewed Notion's tools: the page never says they run without asking.
    expect(within(included).queryByText(/without asking/)).toBeNull();
    fireEvent.click(within(included).getByRole("switch", { name: "write on for agents" }));
    await waitFor(() => expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "notion", { disabledTools: ["write"] }));
  });

  it("goes to read only at once where that is ours to keep, with no sign-in", async () => {
    const entry = catalogueEntry({ id: "notion", name: "Notion", authType: "oauth", added: true, accessLevels: ["read", "write"] });
    const at = (access: "read" | "write", tools = [tool("search"), tool("write")]) =>
      connected({ oauth: { state: "connected", access }, tools });
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [at("write")], catalogue: [entry] }));
    api.updateMcpServer.mockResolvedValue(at("read", [tool("search")]));
    renderPlugins("/plugins/mcp/notion");
    expect(await screen.findByText("Your account · Read & write")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Read only/ }));
    await waitFor(() => expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "notion", { access: "read" }));
    expect(await screen.findByText("Your account · Read only")).toBeTruthy();
    expect(api.startMcpOAuth).not.toHaveBeenCalled();
    expect(within(screen.getByRole("group", { name: "Notion tools" })).getAllByRole("listitem")).toHaveLength(1);
  });

  it("says when tools were switched off before, and turns them all on", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [connected({ disabledTools: ["write"] })] }));
    api.updateMcpServer.mockResolvedValue(connected());
    renderPlugins("/plugins/mcp/notion");
    expect(await screen.findByText(/1 tool is switched off/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn all on" }));
    await waitFor(() => expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "notion", { disabledTools: [] }));
    await waitFor(() => expect(screen.queryByText(/switched off/)).toBeNull());
  });

  it("turns the whole of it off for every chat", async () => {
    api.updateMcpServer.mockResolvedValue(connected({ enabled: false }));
    renderPlugins("/plugins/mcp/notion");
    fireEvent.click(await screen.findByRole("switch", { name: "Notion on in your chats" }));
    await waitFor(() => expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "notion", { enabled: false }));
  });

  it("asks before it disconnects", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [connected()], secretsWindow: true }));
    api.deleteMcpServer.mockResolvedValue(undefined);
    renderPlugins("/plugins/mcp/notion");
    fireEvent.click(await screen.findByRole("button", { name: "Disconnect Notion" }));
    const confirm = await screen.findByRole("dialog", { name: "Disconnect Notion?" });
    expect(api.deleteMcpServer).not.toHaveBeenCalled();
    fireEvent.click(within(confirm).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(api.deleteMcpServer).toHaveBeenCalledWith("u1", "notion"));
  });

  it("says what is left to do at a service that lets no app end a sign-in", async () => {
    const entry = catalogueEntry({
      id: "outlook", name: "Outlook", authType: "oauth", accessLevels: ["read", "write"], reviewed: true, endsAtProvider: false, added: true, addedServerId: "outlook",
    });
    const outlook = connected({ id: "outlook", catalogueId: "outlook", name: "Outlook" });
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [outlook], catalogue: [entry] }));
    renderPlugins("/plugins/mcp/outlook");
    expect(await screen.findByText(/Outlook lets only you remove magenticX there/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Disconnect Outlook" }));
    const confirm = await screen.findByRole("dialog", { name: "Disconnect Outlook?" });
    expect(within(confirm).getByText(/to remove magenticX at Outlook too/)).toBeTruthy();
  });

  it("leads to the provider's page where the repositories are picked, once signed in", async () => {
    const page = "https://github.com/apps/magenticx/installations/new";
    const entry = catalogueEntry({
      id: "github", name: "GitHub", authType: "oauth", accessLevels: ["read", "write"], reviewed: true, repositoriesUrl: page, added: true, addedServerId: "github",
    });
    const github = connected({ id: "github", catalogueId: "github", name: "GitHub", oauth: { state: "connected", account: "octocat", access: "read" } });
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [github], catalogue: [entry] }));
    renderPlugins("/plugins/mcp/github");
    const link = await screen.findByRole("link", { name: "Choose repositories" });
    expect(link).toHaveAttribute("href", page);
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    // Our own review, not the service's word: nothing says "what GitHub marks as reading".
    expect(screen.queryByText(/itself marks as reading/)).toBeNull();
  });

  it("before it is connected, offers Connect", async () => {
    renderPlugins("/plugins/mcp/stripe");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    expect(await screen.findByRole("dialog", { name: "Connect Stripe" })).toBeTruthy();
    expect(where()).toBe("/plugins/mcp/stripe");
  });
});

describe("a connector with a choice of access", () => {
  const group = (name: RegExp) => screen.getByRole("region", { name });

  beforeEach(() => {
    api.addMcpServer.mockResolvedValue(gmail("read", { oauth: { state: "connect_needed" } }));
    api.startMcpOAuth.mockResolvedValue("https://accounts.google.com/o/oauth2/v2/auth?x=1");
    vi.stubGlobal("open", vi.fn(() => ({ location: { href: "" }, close: vi.fn(), closed: false, focus: vi.fn() })));
  });

  it("shows its tools before connecting, by our rules and not the server's claim", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [], catalogue: [gmailEntry()] }));
    renderPlugins("/plugins/mcp/gmail");
    expect(await screen.findByRole("heading", { level: 2, name: "Gmail" })).toBeTruthy();
    expect(within(group(/^Reads/)).getByText("Search your email.")).toBeTruthy();
    expect(within(group(/^Changes/)).getByText("Write a draft.")).toBeTruthy();
    expect(within(group(/^Always asks/)).getByText("Send an email.")).toBeTruthy();
  });

  it("starts at read only, lists what each choice covers, and asks the provider for the chosen one", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [], catalogue: [gmailEntry()], secretsWindow: true }));
    renderPlugins("/plugins/mcp/gmail");
    fireEvent.click(await screen.findByRole("button", { name: "Connect" }));
    const dialog = await screen.findByRole("dialog", { name: "Connect Gmail" });
    expect((within(dialog).getByRole("radio", { name: /^Read only/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).queryByText("Send an email.")).toBeNull();
    fireEvent.click(within(dialog).getByRole("radio", { name: /^Read & write/ }));
    expect(within(dialog).getByText("Send an email.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue to Gmail" }));
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "gmail", { popup: true, access: "write" }));
  });

  it("says whose account it is and what it may do, and widens it on request", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [gmail("read")], catalogue: [gmailEntry({ added: true })], secretsWindow: true }));
    renderPlugins("/plugins/mcp/gmail");
    expect(await screen.findByText("maria@example.com · Read only")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /^Read & write/ }));
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "gmail", { popup: true, access: "write" }));
  });

  it("lists what the agents last did there, each opening its chat, and a private chat unnamed", async () => {
    const did = (id: string, tool: string, over = {}) => ({
      id, tool, calls: 1, errors: 0, at: new Date().toISOString(), conversationId: "c1", conversationTitle: "Party invitation", ...over,
    });
    api.getConnectorActivity.mockResolvedValue([
      did("1", "send_message"),
      did("2", "search_threads", { calls: 4 }),
      did("3", "create_draft", { errors: 1 }),
      did("4", "search_threads", { conversationId: null, conversationTitle: null }),
      did("5", "get_thread"),
    ]);
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [gmail("read")], catalogue: [gmailEntry({ added: true })], secretsWindow: true }));
    renderPlugins("/plugins/mcp/gmail");
    const sent = await screen.findByRole("link", { name: /^Send message Party invitation/ });
    expect(sent).toHaveAttribute("href", "/c/c1");
    expect(screen.getByText("4 times", { exact: false })).toBeTruthy();
    expect(screen.getByText("1 failed", { exact: false })).toBeTruthy();
    expect(screen.getByText("Private chat").closest("a")).toBeNull();
    expect(screen.queryByText("Get thread")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show all 5" }));
    expect(screen.getByText("Get thread")).toBeTruthy();
  });

  it("takes another account only when that is asked for", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [gmail("read")], catalogue: [gmailEntry({ added: true })], secretsWindow: true }));
    renderPlugins("/plugins/mcp/gmail");
    fireEvent.keyDown(await screen.findByRole("button", { name: /^More/ }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Use another account" }));
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "gmail", { popup: true, switchAccount: true }));
  });

  it("still says what it will do after a sign-in left half-way", async () => {
    const half = gmail("read", { health: "auth_required", oauth: { state: "connect_needed" }, tools: [] });
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [half], catalogue: [gmailEntry({ added: true })], secretsWindow: true }));
    renderPlugins("/plugins/mcp/gmail");
    expect(await screen.findByText("Send an email.")).toBeTruthy();
    expect(screen.queryByText(/For example:/)).toBeNull();
    expect(within(screen.getByRole("group", { name: "Gmail tools" })).queryByRole("switch")).toBeNull();
  });

  it("shows the access it has once changes are allowed", async () => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [gmail("write")], catalogue: [gmailEntry({ added: true })] }));
    renderPlugins("/plugins/mcp/gmail");
    expect(await screen.findByText("maria@example.com · Read & write")).toBeTruthy();
    expect((screen.getByRole("radio", { name: /^Read & write/ }) as HTMLInputElement).checked).toBe(true);
  });
});

describe("connectors in the chat's menu", () => {
  function wrapper({ children }: { children: ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return createElement(QueryClientProvider, { client }, children);
  }
  const setup = async () => {
    const onError = vi.fn();
    const hook = renderHook(() => useConnectorSwitches("u1", onError), { wrapper });
    await waitFor(() => expect(hook.result.current.connectors).toHaveLength(3));
    return { ...hook, onError };
  };
  const states = (result: { current: ReturnType<typeof useConnectorSwitches> }) =>
    result.current.connectors.map(({ id, on }) => [id, on]);

  beforeEach(() => {
    api.getMcpServers.mockResolvedValue(mcpList({ servers: [tavily(), connected(), linear({ enabled: false })] }));
  });

  it("has the switch of the connector's own page: the same request, off for everything", async () => {
    api.updateMcpServer.mockResolvedValue(connected({ enabled: false }));
    const { result } = await setup();
    // One switched off stays in the list, or it could never be switched back on from here.
    expect(states(result)).toEqual([["r-tavily", true], ["notion", true], ["linear", false]]);
    act(() => result.current.toggle("notion"));
    await waitFor(() => expect(states(result)).toEqual([["r-tavily", true], ["notion", false], ["linear", false]]));
    expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "notion", { enabled: false });
  });

  it("puts back only the switch whose save failed", async () => {
    let fail!: (error: Error) => void;
    api.updateMcpServer.mockReturnValueOnce(new Promise((_, reject) => (fail = reject))).mockResolvedValue(linear());
    const { result, onError } = await setup();
    act(() => result.current.toggle("notion"));
    act(() => result.current.toggle("linear"));
    await waitFor(() => expect(states(result)).toEqual([["r-tavily", true], ["notion", false], ["linear", true]]));
    await act(async () => fail(new Error("down")));
    await waitFor(() => expect(states(result)).toEqual([["r-tavily", true], ["notion", true], ["linear", true]]));
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it("are a submenu of switches that keep the menu open, and sit in the menu itself on a phone", () => {
    const onToggleConnector = vi.fn();
    const onManageConnectors = vi.fn();
    const rows = (connectors: Parameters<typeof composerMenuItems>[0]["connectors"], compact = false) =>
      composerMenuItems({
        t: i18n.getFixedT(null, "chat"),
        platform: "win",
        onUpload: vi.fn(),
        connectors,
        onToggleConnector,
        onManageConnectors,
        compact,
        modes: [],
        commands: null,
        onCommands: vi.fn(),
      });
    const list = [
      { id: "notion", name: "Notion", logoHost: "notion.com", on: true },
      { id: "linear", name: "Linear", logoHost: null, on: false },
    ];
    const submenu = rows(list).find((item) => item.id === "connectors") as ComposerMenuItem;
    expect(submenu.items?.map((item) => [item.label, item.checked, item.keepOpen])).toEqual([
      ["Notion", true, true],
      ["Linear", false, true],
      ["Manage connectors", undefined, undefined],
    ]);
    submenu.items?.[1].onSelect();
    expect(onToggleConnector).toHaveBeenCalledWith("linear");
    expect(rows(list, true).map((item) => item.label)).toEqual(["Upload files", "Notion", "Linear", "Commands"]);
    // None connected yet: one row that leads to where they are. No menu to offer them: none.
    rows([]).find((item) => item.label === "Connectors")?.onSelect();
    expect(onManageConnectors).toHaveBeenCalledTimes(1);
    expect(rows(null).map((item) => item.label)).toEqual(["Upload files", "Commands"]);
  });
});
