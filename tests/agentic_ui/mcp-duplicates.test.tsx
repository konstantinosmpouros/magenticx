// @vitest-environment happy-dom
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One server, one row: the add dialog on the bridge's `409
 * mcp_server_duplicate` (a clear "you already have it" step, with "Replace
 * with the catalogue version" for one added by URL at a catalogue
 * entry's address), and catalogue rows marked "added by URL" whose page
 * offers the catalogue version.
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

import { ApiError } from "@/shared/lib/http";
import type { McpServersResponse } from "@/shared/lib/types";
import { catalogueEntry, mcpList, server } from "./fixtures/mcpServers";
import { findRow, renderPluginsPage } from "./fixtures/pluginsPage";

function renderAt(path: string, list: McpServersResponse = mcpList()) {
  api.getMcpServers.mockResolvedValue(list);
  return renderPluginsPage(path, ws);
}

/** A stand-in popup: what `window.open` hands back when popups are allowed. */
function fakePopup() {
  return { location: { href: "" }, closed: false, close: vi.fn() } as unknown as Window;
}

async function addWeather() {
  fireEvent.click(within(await findRow("Weather")).getByRole("button", { name: "Add Weather" }));
}

let openSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  api.getPlatformSkills.mockResolvedValue([]);
  api.searchCatalogue.mockResolvedValue({ results: [], total: 0, limit: 6, offset: 0, remoteEnabled: true });
  api.testNewMcpServer.mockResolvedValue({
    ok: true, errorCode: null, transport: "streamable_http", tools: [], latencyMs: null, authHint: "none",
  });
  api.secretsStepUpUrl.mockImplementation((popup: boolean) => (popup ? "/step-up?popup=1" : "/step-up"));
  openSpy = vi.spyOn(window, "open").mockImplementation(() => fakePopup());
});

afterEach(() => {
  openSpy.mockRestore();
});

const duplicateOf = (detail: Record<string, unknown>) =>
  new ApiError("You already have it", { status: 409, detailObject: { code: "mcp_server_duplicate", ...detail } });

const TAVILY_BY_URL = {
  message: "You already have Tavily (added by URL): it is the same server.",
  existingServerId: "r-tavily",
  existingKind: "remote",
  name: "Tavily",
  catalogueId: "weather",
};

describe("a server the user already has", () => {
  it("explains a catalogue add refused as a duplicate and replaces the server added by URL", async () => {
    const replaced = server({
      id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather",
      replaced: { serverId: "r-tavily", keyCarried: true, keyRequired: false },
    });
    api.addMcpServer.mockRejectedValueOnce(duplicateOf(TAVILY_BY_URL)).mockResolvedValueOnce(replaced);
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    await addWeather();

    const dialog = await screen.findByRole("dialog", { name: "Already added" });
    const notice = within(dialog).getByRole("alert");
    expect(notice.textContent).toContain("You already have Tavily");
    expect(notice.textContent).toContain("(added by URL)");
    expect(toast).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Replace with the catalogue version" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenLastCalledWith("u1", { catalogueId: "weather", replaceServerId: "r-tavily" }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Already added" })).toBeNull());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: "Weather replaced with the catalogue version",
      description: expect.stringContaining("key and tool choices moved over"),
    }));
  });

  it("says when the key could not be moved", async () => {
    api.addMcpServer.mockRejectedValueOnce(duplicateOf(TAVILY_BY_URL)).mockResolvedValueOnce(server({
      id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather",
      replaced: { serverId: "r-tavily", keyCarried: false, keyRequired: true },
    }));
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    await addWeather();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "Already added" }))
      .getByRole("button", { name: "Replace with the catalogue version" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      description: expect.stringContaining("add it again"),
    })));
  });

  it("only explains a custom add that duplicates a catalogue server: no replace", async () => {
    api.addMcpServer.mockRejectedValueOnce(duplicateOf({
      message: "You already have Notion: it is the same server.",
      existingServerId: "notion", existingKind: "catalogue", name: "Notion", catalogueId: "notion",
    }));
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    fireEvent.keyDown(await screen.findByRole("button", { name: "Add" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Connector by URL" }));
    const form = await screen.findByRole("dialog", { name: "New connector" });
    fireEvent.change(within(form).getByLabelText("URL"), { target: { value: "https://mcp.notion.com/mcp" } });
    fireEvent.blur(within(form).getByLabelText("URL"));
    const add = within(form).getByRole("button", { name: "Add connector" });
    await waitFor(() => expect(add).not.toBeDisabled());
    fireEvent.click(add);
    const dialog = await screen.findByRole("dialog", { name: "Already added" });
    expect(within(dialog).getByRole("alert").textContent).toContain("You already have Notion");
    expect(within(dialog).queryByRole("button", { name: "Replace with the catalogue version" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Already added" })).toBeNull());
  });

  it("offers the catalogue version on the page of one added by the URL of a connector we list", async () => {
    const own = server({ id: "r-weather", name: "Weather", url: "https://mcp.weather.com/mcp" });
    const list = mcpList({
      secretsWindow: true,
      servers: [own],
      catalogue: [catalogueEntry({
        id: "weather", name: "Weather", authType: "none", added: true, addedByUrl: true, addedServerId: "r-weather",
      })],
    });
    renderAt("/plugins", list);
    // The user has it: once, on top, and nothing in Browse adds it a second time.
    const row = await findRow("Weather");
    expect(screen.getAllByRole("article", { name: "Weather" })).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Add Weather" })).toBeNull();
    fireEvent.click(within(row).getByRole("button", { name: "Weather" }));
    fireEvent.keyDown(await screen.findByRole("button", { name: "More for Weather" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Use the catalogue version" }));
    const step = await screen.findByRole("dialog", { name: "Already added" });
    api.addMcpServer.mockResolvedValueOnce(server({ id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather" }));
    fireEvent.click(within(step).getByRole("button", { name: "Replace with the catalogue version" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", { catalogueId: "weather", replaceServerId: "r-weather" }),
    );
  });
});
