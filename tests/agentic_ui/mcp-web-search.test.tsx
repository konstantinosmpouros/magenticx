// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plugins, "Searches the web": only a web search server's
 * results get source citations in answers.
 *
 * Pinned: the custom server form has a keyboard-reachable switch (the
 * project's ToggleSwitch, off by default) labelled "Searches the web" with
 * its helper text, and Add sends `webSearch: true` only when it is on; editing
 * a custom server flips it with a PATCH of that field alone; a catalogue
 * server's flag is read-only — a "Web search" chip on the catalogue card and
 * on a server's page, and no switch when its key is edited.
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
    searchCatalogue: vi.fn(),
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

import type { McpServersResponse } from "@/shared/lib/types";
import { catalogueEntry, mcpList, myTools } from "./fixtures/mcpServers";
import { renderPluginsPage } from "./fixtures/pluginsPage";

function renderAt(path: string, list: McpServersResponse = mcpList()) {
  api.getMcpServers.mockResolvedValue(list);
  return renderPluginsPage(path, ws);
}

async function openCustomForm() {
  renderAt("/plugins");
  fireEvent.keyDown(await screen.findByRole("button", { name: "New" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "MCP server" }));
  const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
  fireEvent.click(within(dialog).getByRole("button", { name: "Advanced" }));
  return dialog;
}

async function fillCustom(dialog: HTMLElement) {
  fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: "My search" } });
  const url = within(dialog).getByLabelText("URL");
  fireEvent.change(url, { target: { value: "https://search.example.com/mcp" } });
  fireEvent.blur(url);
  await waitFor(() => expect(within(dialog).getByRole("button", { name: "Add server" })).not.toBeDisabled());
}

/** Open a server's edit dialog from its page's ⋯ menu (a catalogue server's is its key: "Add key"). */
async function openEdit(name: string, { catalogue = false }: { catalogue?: boolean } = {}) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `More for ${name}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: catalogue ? "Add key" : "Edit" }));
  return screen.findByRole("dialog", { name: catalogue ? `${name} key` : `Edit ${name}` });
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  api.getPlatformSkills.mockResolvedValue([]);
  api.searchCatalogue.mockResolvedValue({ results: [], total: 0, limit: 6, offset: 0, remoteEnabled: true });
  api.testNewMcpServer.mockResolvedValue({
    ok: true, errorCode: null, transport: "streamable_http", tools: [], latencyMs: null, authHint: "none",
  });
  api.secretsStepUpUrl.mockImplementation((popup: boolean) => (popup ? "/step-up?popup=1" : "/step-up"));
});

describe("the custom server form", () => {
  it("has a 'Searches the web' switch, off by default, with its helper text", async () => {
    const dialog = await openCustomForm();
    const toggle = within(dialog).getByRole("switch", { name: "Searches the web" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle.tagName).toBe("BUTTON"); // focusable, Space/Enter toggle it
    const hint = within(dialog).getByText("Its results get source citations in answers.");
    expect(toggle.getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("sends webSearch: true when switched on (the visible label toggles it too)", async () => {
    api.addMcpServer.mockResolvedValue(myTools({ id: "r-my-search", name: "My search", webSearch: true }));
    const dialog = await openCustomForm();
    await fillCustom(dialog);
    fireEvent.click(within(dialog).getByText("Searches the web"));
    expect(within(dialog).getByRole("switch", { name: "Searches the web" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", {
        name: "My search",
        url: "https://search.example.com/mcp",
        webSearch: true,
      }),
    );
  });

  it("leaves webSearch out when the switch stays off", async () => {
    api.addMcpServer.mockResolvedValue(myTools());
    const dialog = await openCustomForm();
    await fillCustom(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", {
        name: "My search",
        url: "https://search.example.com/mcp",
      }),
    );
  });
});

describe("editing", () => {
  it("flips a custom server's flag with a PATCH of that field alone", async () => {
    api.updateMcpServer.mockResolvedValue(myTools({ webSearch: true }));
    renderAt("/plugins/mcp/r-my-tools");
    const dialog = await openEdit("My tools");
    const toggle = within(dialog).getByRole("switch", { name: "Searches the web" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    fireEvent.click(toggle);
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { webSearch: true }),
    );
  });

  it("shows no switch for a catalogue server: its flag is the catalogue's", async () => {
    const list = mcpList();
    list.servers = list.servers.map((s) =>
      s.id === "notion" ? { ...s, authType: "token", oauth: null, health: "ok" } : s,
    );
    renderAt("/plugins/mcp/notion", list);
    const dialog = await openEdit("Notion", { catalogue: true });
    expect(within(dialog).queryByRole("switch", { name: "Searches the web" })).toBeNull();
  });
});

describe("read-only chips", () => {
  it("names each catalogue card's kind: web search, and only for a web search entry", async () => {
    // No entry is built in: the card says whatever kind the catalogue gives it.
    const list = mcpList();
    renderAt("/plugins", {
      ...list,
      catalogue: [
        ...list.catalogue,
        catalogueEntry({ id: "searchco", name: "SearchCo", webSearch: true, category: "search" }),
      ],
    });
    expect(within(await screen.findByRole("article", { name: "SearchCo" })).getByText("Web search")).toBeTruthy();
    const github = screen.getByRole("article", { name: "GitHub" });
    expect(within(github).queryByText("Web search")).toBeNull();
    expect(within(github).getByText("Developer")).toBeTruthy();
  });

  it("marks a web search server's page, and not the others", async () => {
    const { unmount } = renderAt("/plugins/mcp/r-tavily");
    expect(await screen.findByRole("heading", { level: 2, name: "Tavily" })).toBeTruthy();
    expect(screen.getByText("Web search")).toBeTruthy();
    unmount();
    renderAt("/plugins/mcp/r-my-tools");
    expect(await screen.findByRole("heading", { level: 2, name: "My tools" })).toBeTruthy();
    expect(screen.queryByText("Web search")).toBeNull();
  });
});
