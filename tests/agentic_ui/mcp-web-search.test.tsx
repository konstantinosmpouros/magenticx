// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plugins → MCP servers, "Searches the web": only a web search server's
 * results get source citations in answers.
 *
 * Pinned: the custom server form has a keyboard-reachable switch (the
 * project's ToggleSwitch, off by default) labelled "Searches the web" with
 * its helper text, and Add sends `webSearch: true` only when it is on; editing
 * a custom server flips it with a PATCH of that field alone; a catalogue
 * server's flag is read-only — a "Web search" chip on the catalogue entry and
 * on the row, and no switch when its key is edited.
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
import type { McpServersResponse } from "@/shared/lib/types";
import { catalogueEntry, mcpList, myTools } from "./fixtures/mcpServers";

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

async function openCustomForm() {
  const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
  fireEvent.click(within(dialog).getByText("Custom server"));
  return screen.findByRole("dialog", { name: "Custom server" });
}

function fillCustom(dialog: HTMLElement) {
  fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "My search" } });
  fireEvent.change(within(dialog).getByLabelText("URL"), {
    target: { value: "https://search.example.com/mcp" },
  });
}

/** Open a server's edit dialog from its ⋯ menu (a catalogue server's is its key: "Add key"). */
async function openEdit(name: string, { catalogue = false }: { catalogue?: boolean } = {}) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `More for ${name}` }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: catalogue ? "Add key" : "Edit" }));
  return screen.findByRole("dialog", { name: catalogue ? `${name} key` : `Edit ${name}` });
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  api.secretsStepUpUrl.mockImplementation((popup: boolean) => (popup ? "/step-up?popup=1" : "/step-up"));
});

describe("the custom server form", () => {
  it("has a 'Searches the web' switch, off by default, with its helper text", async () => {
    renderTab();
    const dialog = await openCustomForm();
    const toggle = within(dialog).getByRole("switch", { name: "Searches the web" });
    expect(toggle).toHaveAttribute("aria-checked", "false");
    expect(toggle.tagName).toBe("BUTTON"); // focusable, Space/Enter toggle it
    const hint = within(dialog).getByText("Its results get source citations in answers.");
    expect(toggle.getAttribute("aria-describedby")).toBe(hint.id);
  });

  it("sends webSearch: true when switched on (the visible label toggles it too)", async () => {
    api.addMcpServer.mockResolvedValue(myTools({ id: "r-my-search", name: "My search", webSearch: true }));
    renderTab();
    const dialog = await openCustomForm();
    fillCustom(dialog);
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
    renderTab();
    const dialog = await openCustomForm();
    fillCustom(dialog);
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
    renderTab(mcpList(), <Harness startOpen={false} />);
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
    renderTab(list, <Harness startOpen={false} />);
    const dialog = await openEdit("Notion", { catalogue: true });
    expect(within(dialog).queryByRole("switch", { name: "Searches the web" })).toBeNull();
  });
});

describe("read-only chips", () => {
  it("names each catalogue card's kind: web search, and only for a web search entry", async () => {
    // No entry is built in: the card says whatever kind the catalogue gives it.
    const list = mcpList();
    renderTab({
      ...list,
      catalogue: [
        ...list.catalogue,
        catalogueEntry({ id: "searchco", name: "SearchCo", webSearch: true, category: "search" }),
      ],
    });
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    const search = within(dialog).getByText("SearchCo").closest("article") as HTMLElement;
    expect(within(search).getByText("Web search")).toBeTruthy();
    const github = within(dialog).getByText("GitHub").closest("article") as HTMLElement;
    expect(within(github).queryByText("Web search")).toBeNull();
    expect(within(github).getByText("Code & docs")).toBeTruthy();
  });

  it("marks a web search server's row, and not the others", async () => {
    renderTab(mcpList(), <Harness startOpen={false} />);
    const tavilyRow = (await screen.findByRole("button", { name: "Tavily" })).closest("li") as HTMLElement;
    expect(within(tavilyRow).getByText("Web search")).toBeTruthy();
    const myRow = screen.getByRole("button", { name: "My tools" }).closest("li") as HTMLElement;
    expect(within(myRow).queryByText("Web search")).toBeNull();
  });
});
