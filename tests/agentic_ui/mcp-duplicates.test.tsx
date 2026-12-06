// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * One server, one row: the add dialog on the bridge's `409
 * mcp_server_duplicate` (a clear "you already have it" step, with "Replace
 * with the catalogue version" for a server added by URL at a catalogue
 * entry's address), and catalogue cards marked "Added by URL".
 */

const { api, toast } = vi.hoisted(() => ({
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
  },
  toast: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));

import McpServersTab from "@/features/plugins/components/McpServersTab";
import { ApiError } from "@/shared/lib/http";
import type { McpServersResponse } from "@/shared/lib/types";
import { catalogueEntry, mcpList, server } from "./fixtures/mcpServers";

/** The tab with "+ New MCP server" open, as the page header opens it. */
function Harness({ startOpen = true }: { startOpen?: boolean }) {
  const [open, setOpen] = useState(startOpen);
  return <McpServersTab userId="u1" addOpen={open} onAddOpenChange={setOpen} />;
}

function renderTab(list: McpServersResponse = mcpList(), ui = <Harness />) {
  api.getMcpServers.mockResolvedValue(list);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
      <MemoryRouter initialEntries={["/plugins?tab=mcp"]}>{ui}</MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

/** A stand-in popup: what `window.open` hands back when popups are allowed. */
function fakePopup() {
  return { location: { href: "" }, closed: false, close: vi.fn() } as unknown as Window;
}

async function openCustomForm() {
  const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
  fireEvent.click(within(dialog).getByText("Custom server"));
  return screen.findByRole("dialog", { name: "Custom server" });
}

function fillCustom(dialog: HTMLElement, { token = "" }: { token?: string } = {}) {
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "My tools" } });
  fireEvent.change(within(dialog).getByLabelText("URL"), {
    target: { value: "https://tools.example.com/mcp" },
  });
  if (token) {
    fireEvent.change(within(dialog).getByLabelText("Authorization token"), {
      target: { value: token },
    });
  }
}

let openSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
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
    renderTab(mcpList({ secretsWindow: true }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "New MCP server" }))
      .getByRole("button", { name: "Add Weather" }));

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
      description: expect.stringContaining("key, trust and tool choices moved over"),
    }));
  });

  it("says when the key could not be moved", async () => {
    api.addMcpServer.mockRejectedValueOnce(duplicateOf(TAVILY_BY_URL)).mockResolvedValueOnce(server({
      id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather",
      replaced: { serverId: "r-tavily", keyCarried: false, keyRequired: true },
    }));
    renderTab(mcpList({ secretsWindow: true }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "New MCP server" }))
      .getByRole("button", { name: "Add Weather" }));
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
    renderTab(mcpList({ secretsWindow: true }));
    const form = await openCustomForm();
    fillCustom(form);
    fireEvent.click(within(form).getByRole("button", { name: "Add server" }));
    const dialog = await screen.findByRole("dialog", { name: "Already added" });
    expect(within(dialog).getByRole("alert").textContent).toContain("You already have Notion");
    expect(within(dialog).queryByRole("button", { name: "Replace with the catalogue version" })).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Already added" })).toBeNull());
  });

  it("marks a catalogue card added by URL, whose Replace opens the same step", async () => {
    renderTab(mcpList({
      secretsWindow: true,
      catalogue: [catalogueEntry({
        id: "weather", name: "Weather", authType: "none", added: true, addedByUrl: true, addedServerId: "r-weather",
      })],
    }));
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    const card = within(dialog).getByText("Weather").closest("article") as HTMLElement;
    expect(within(card).getByText("Added by URL")).toBeTruthy();
    expect(within(card).queryByRole("button", { name: "Add Weather" })).toBeNull();
    fireEvent.click(within(card).getByRole("button", { name: /Replace Weather added by URL/ }));
    const step = await screen.findByRole("dialog", { name: "Already added" });
    api.addMcpServer.mockResolvedValueOnce(server({ id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather" }));
    fireEvent.click(within(step).getByRole("button", { name: "Replace with the catalogue version" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", { catalogueId: "weather", replaceServerId: "r-weather" }),
    );
  });
});
