// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { MemoryRouter } from "react-router-dom";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plugins → MCP servers, "+ New MCP server" and Edit (plan 46 §4.4.1): the
 * catalogue step (add, add with a key, connect), the custom form with the
 * Claude API's fields, Test connection (tools and access, or a friendly
 * reason), `oauth_required` turning Save into Connect, write-only key fields
 * that are cleared the moment the form is sent, and the fresh sign-in
 * (step-up) that a key write may need — first when the window is known to be
 * closed, else on the bridge's 403, retried once.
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
import { catalogueEntry, mcpList, myTools, notion, server, tool } from "./fixtures/mcpServers";

const STEP_UP = new ApiError("Confirm it's you", {
  status: 403,
  detailObject: { code: "step_up_required", message: "Confirm it's you" },
});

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

/** The popup-ending page's answer, as it arrives from our own origin. */
function answer(data: Record<string, unknown>, origin = window.location.origin) {
  act(() => {
    window.dispatchEvent(new MessageEvent("message", { data, origin }));
  });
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

describe("the catalogue step", () => {
  it("lists the catalogue with one Add each and what adding asks for, the ones you have marked Added", async () => {
    renderTab();
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    const github = within(dialog).getByText("GitHub").closest("article") as HTMLElement;
    expect(within(github).getByText("Add")).toBeTruthy();
    expect(within(github).getByText("Sign in with GitHub")).toBeTruthy();
    const linear = within(dialog).getByText("Linear").closest("article") as HTMLElement;
    expect(within(linear).getByText("Add")).toBeTruthy();
    expect(within(linear).getByText("Needs your key")).toBeTruthy();
    const weather = within(dialog).getByText("Weather").closest("article") as HTMLElement;
    expect(within(weather).getByText("Free, no key")).toBeTruthy();
    const added = within(dialog).getByText("Notion").closest("article") as HTMLElement;
    expect(within(added).getByText("Added")).toBeTruthy();
    expect(within(added).queryByRole("button", { name: "Add Notion" })).toBeNull();
  });

  it("searches the catalogue by name, description or tool", async () => {
    renderTab();
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    fireEvent.change(within(dialog).getByLabelText("Search the catalogue"), { target: { value: "forecast" } });
    expect(within(dialog).getByText("Weather")).toBeTruthy();
    expect(within(dialog).queryByText("GitHub")).toBeNull();
    expect(within(dialog).getByText("1 of 4 servers")).toBeTruthy();
  });

  it("filters behind one button, shows the choices as pills, and a pill removes its choice", async () => {
    renderTab();
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Filters" }), { key: "Enter" });
    const needs = await screen.findByRole("group", { name: "What it needs" });
    // Each choice counts the servers it matches: Weather is the one free entry.
    const free = within(needs).getByRole("menuitemcheckbox", { name: /Free, no key/ });
    expect(within(free).getByText("1")).toBeTruthy();
    fireEvent.click(free);
    // Ticking keeps the panel open, and the cards behind follow at once. (While the
    // menu is open Radix hides the rest from the accessibility tree: `hidden: true`.)
    expect(screen.getByRole("group", { name: "What it needs" })).toBeTruthy();
    expect(within(dialog).getByRole("button", { name: "Filters, 1 on", hidden: true })).toBeTruthy();
    expect(within(dialog).getByText("Weather")).toBeTruthy();
    expect(within(dialog).queryByText("GitHub")).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Remove filter: Free, no key", hidden: true }));
    expect(within(dialog).getByText("GitHub")).toBeTruthy();
    expect(within(dialog).queryByRole("button", { name: /Remove filter/, hidden: true })).toBeNull();
  });

  it("offers every catalogue kind, each with its count", async () => {
    renderTab();
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Filters" }), { key: "Enter" });
    const kinds = await screen.findByRole("group", { name: "Kind" });
    const options = within(kinds).getAllByRole("menuitemcheckbox");
    expect(options.map((o) => o.textContent?.replace(/\d+$/, ""))).toEqual([
      "Docs", "Web search", "Developer", "Analytics", "Observability", "Productivity", "Comms", "Content",
      "Image", "Video", "Audio", "3D", "Finance", "Automation", "Maps & travel",
    ]);
    // The fixture: Notion is productivity, the other three code.
    expect(within(within(kinds).getByRole("menuitemcheckbox", { name: /Productivity/ })).getByText("1")).toBeTruthy();
    expect(within(within(kinds).getByRole("menuitemcheckbox", { name: /Developer/ })).getByText("3")).toBeTruthy();
  });

  it("hides the servers already added, and offers to clear a filter that leaves none", async () => {
    renderTab();
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "Filters" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "Hide added" }));
    expect(within(dialog).queryByText("Notion")).toBeNull();
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: /Productivity/ }));
    expect(within(dialog).getByText("No catalogue server matches.")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear the filters", hidden: true }));
    expect(within(dialog).getByText("Notion")).toBeTruthy();
  });

  it("adds a keyless server in one step", async () => {
    api.addMcpServer.mockResolvedValue(server({ id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather" }));
    renderTab();
    const dialog = await screen.findByRole("dialog", { name: "New MCP server" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add Weather" }));
    await waitFor(() => expect(api.addMcpServer).toHaveBeenCalledWith("u1", { catalogueId: "weather" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "New MCP server" })).toBeNull());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Weather added" }));
  });

  it("asks for a key, signs in first when the window is closed, then saves the key", async () => {
    const linear = server({ id: "linear", kind: "catalogue", catalogueId: "linear", name: "Linear", authType: "token" });
    api.addMcpServer.mockResolvedValue(linear);
    api.updateMcpServer.mockResolvedValue({ ...linear, secret: { state: "saved", hint: null, createdAt: null, lastUsedAt: null, usesToday: null } });
    renderTab();
    fireEvent.click(within(await screen.findByRole("dialog", { name: "New MCP server" })).getByRole("button", { name: "Add Linear" }));
    const dialog = await screen.findByRole("dialog", { name: "Add Linear" });
    const key = within(dialog).getByLabelText("Linear key") as HTMLInputElement;
    expect(key.type).toBe("password");
    fireEvent.change(key, { target: { value: "lin_secret" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));

    // Cleared at once, and the sign-in popup opens before anything is sent.
    expect(key.value).toBe("");
    expect(openSpy).toHaveBeenCalledWith("/step-up?popup=1", "magenticx-step-up", expect.any(String));
    expect(api.addMcpServer).not.toHaveBeenCalled();
    expect(await within(dialog).findByText(/Confirm it's you in the Microsoft window/)).toBeTruthy();

    answer({ type: "magenticx:step-up", ok: true });
    await waitFor(() => expect(api.addMcpServer).toHaveBeenCalledWith("u1", { catalogueId: "linear" }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "linear", { authorizationToken: "lin_secret" }),
    );
  });

  describe("a server whose key is optional", () => {
    const exaKey = { header: "x-api-key", optional: true, url: "https://dashboard.exa.ai/api-keys" };
    const withExa = () =>
      mcpList({
        catalogue: [
          ...mcpList().catalogue,
          catalogueEntry({ id: "exa", name: "Exa", authType: "token", key: exaKey, description: "Web search" }),
        ],
      });
    const exa = server({ id: "exa", kind: "catalogue", catalogueId: "exa", name: "Exa", key: exaKey });

    it("is added without a key and without a sign-in", async () => {
      api.addMcpServer.mockResolvedValue(exa);
      renderTab(withExa());
      const picker = await screen.findByRole("dialog", { name: "New MCP server" });
      const item = within(picker).getByText("Exa").closest("article") as HTMLElement;
      expect(within(item).getByText("Add")).toBeTruthy();
      expect(within(item).getByText("Free · key optional")).toBeTruthy();
      fireEvent.click(within(picker).getByRole("button", { name: "Add Exa" }));
      const dialog = await screen.findByRole("dialog", { name: "Add Exa" });
      expect(within(dialog).getByText(/without a key it runs at its free limits/)).toBeTruthy();
      expect(within(dialog).getByText(/“x-api-key: …”/)).toBeTruthy();
      const link = within(dialog).getByRole("link", { name: /Get your Exa key/ });
      expect(link).toHaveAttribute("href", "https://dashboard.exa.ai/api-keys");
      expect(link).toHaveAttribute("target", "_blank");
      expect(link.getAttribute("rel")).toContain("noopener");

      fireEvent.click(within(dialog).getByRole("button", { name: "Add without a key" }));
      await waitFor(() => expect(api.addMcpServer).toHaveBeenCalledWith("u1", { catalogueId: "exa" }));
      expect(openSpy).not.toHaveBeenCalled();
      expect(api.updateMcpServer).not.toHaveBeenCalled();
    });

    it("takes a key on the way, behind the sign-in", async () => {
      api.addMcpServer.mockResolvedValue(exa);
      api.updateMcpServer.mockResolvedValue({ ...exa, authType: "header", authHeader: "x-api-key" });
      renderTab(withExa());
      fireEvent.click(within(await screen.findByRole("dialog", { name: "New MCP server" })).getByRole("button", { name: "Add Exa" }));
      const dialog = await screen.findByRole("dialog", { name: "Add Exa" });
      fireEvent.change(within(dialog).getByLabelText("Exa key"), { target: { value: "exa_secret" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));
      expect(openSpy).toHaveBeenCalledWith("/step-up?popup=1", "magenticx-step-up", expect.any(String));
      answer({ type: "magenticx:step-up", ok: true });
      await waitFor(() =>
        expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "exa", { authorizationToken: "exa_secret" }),
      );
    });

    it("offers Add key on its row while it runs keyless", async () => {
      api.updateMcpServer.mockResolvedValue(exa);
      renderTab(mcpList({ servers: [exa], secretsWindow: true }), <Harness startOpen={false} />);
      fireEvent.keyDown(await screen.findByRole("button", { name: "More for Exa" }), { key: "Enter" });
      fireEvent.click(await screen.findByRole("menuitem", { name: "Add key" }));
      const dialog = await screen.findByRole("dialog", { name: "Exa key" });
      fireEvent.change(within(dialog).getByLabelText("Exa key"), { target: { value: "exa_secret" } });
      fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
      await waitFor(() =>
        expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "exa", { authorizationToken: "exa_secret" }),
      );
    });
  });

  it("connects an OAuth vendor: adds it and opens the provider in the popup of the same click", async () => {
    const github = notion({ id: "github", catalogueId: "github", name: "GitHub" });
    api.addMcpServer.mockResolvedValue(github);
    api.startMcpOAuth.mockResolvedValue("https://github.com/login/oauth/authorize?x=1");
    renderTab(mcpList({ secretsWindow: true }));
    fireEvent.click(within(await screen.findByRole("dialog", { name: "New MCP server" })).getByRole("button", { name: "Add GitHub" }));
    const popup = openSpy.mock.results[0]?.value as Window;
    expect(openSpy).toHaveBeenCalledWith("about:blank", "magenticx-mcp-oauth", expect.any(String));
    await waitFor(() =>
      expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "github", { popup: true }),
    );
    await waitFor(() => expect(popup.location.href).toBe("https://github.com/login/oauth/authorize?x=1"));
    expect(await screen.findByText("Finish signing in to GitHub in the window that opened.")).toBeTruthy();

    answer({ type: "magenticx:mcp-oauth", server_id: "github", ok: true, error_code: null });
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Connected to GitHub" })),
    );
  });
});

describe("the custom server form", () => {
  it("asks for exactly the Claude API's fields, the key write-only, a custom header under Advanced", async () => {
    renderTab(mcpList({ secretsWindow: true }));
    const dialog = await openCustomForm();
    expect(within(dialog).getByLabelText("Name")).toBeTruthy();
    expect(within(dialog).getByLabelText("URL")).toBeTruthy();
    const token = within(dialog).getByLabelText("Authorization token") as HTMLInputElement;
    expect(token.type).toBe("password");
    expect(token.autocomplete).toBe("new-password");
    // No auth-type picker; the header waits under Advanced.
    expect(within(dialog).queryByRole("combobox")).toBeNull();
    expect(within(dialog).queryByLabelText("Custom header name")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Advanced" }));
    expect(within(dialog).getByLabelText("Custom header name")).toBeTruthy();
    expect((within(dialog).getByLabelText("Custom header value") as HTMLInputElement).type).toBe("password");
  });

  it("hints at https:// without blocking (the bridge has the real rules)", async () => {
    renderTab();
    const dialog = await openCustomForm();
    fireEvent.change(within(dialog).getByLabelText("URL"), { target: { value: "http://localhost:8080" } });
    expect(within(dialog).getByText(/Use the server's https:\/\/ address/)).toBeTruthy();
  });

  it("tests the connection: the tools found with their access", async () => {
    api.testNewMcpServer.mockResolvedValue({
      ok: true,
      errorCode: null,
      transport: "streamable_http",
      tools: [tool("lookup"), tool("delete_all", { readOnly: false, destructive: true })],
    });
    renderTab(mcpList({ secretsWindow: true }));
    const dialog = await openCustomForm();
    fillCustom(dialog, { token: "tok_123" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Test connection" }));
    await waitFor(() =>
      expect(api.testNewMcpServer).toHaveBeenCalledWith("u1", {
        name: "My tools",
        url: "https://tools.example.com/mcp",
        authorizationToken: "tok_123",
      }),
    );
    expect(await within(dialog).findByText("Found 2 tools")).toBeTruthy();
    const tools = within(dialog).getByRole("list", { name: "Tools found" });
    expect(within(tools).getByText("lookup")).toBeTruthy();
    expect(within(tools).getByText("Read-only")).toBeTruthy();
    expect(within(tools).getByText("Changes things")).toBeTruthy();
  });

  it.each([
    ["unreachable", /Couldn't reach the server/],
    ["address_not_allowed", /That address isn't allowed/],
    ["sign_in_failed", /turned the key down/],
    ["not_mcp", /isn't an MCP server/],
    ["too_many_tools", /more tools than we allow/],
    ["bad_tool_names", /tool names aren't allowed/],
    ["timeout", /took too long/],
  ])("says why a test failed: %s", async (code, text) => {
    api.testNewMcpServer.mockResolvedValue({ ok: false, errorCode: code, transport: null, tools: [] });
    renderTab();
    const dialog = await openCustomForm();
    fillCustom(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Test connection" }));
    expect(await within(dialog).findByText(text)).toBeTruthy();
  });

  it("turns Save into Connect when the server signs users in with OAuth", async () => {
    api.testNewMcpServer.mockResolvedValue({ ok: false, errorCode: "oauth_required", transport: null, tools: [] });
    const added = server({ id: "r-my-tools", name: "My tools", authType: "oauth", oauth: { state: "connect_needed" } });
    api.addMcpServer.mockResolvedValue(added);
    api.startMcpOAuth.mockResolvedValue("https://auth.example.com/authorize?y=2");
    renderTab(mcpList({ secretsWindow: true }));
    const dialog = await openCustomForm();
    fillCustom(dialog);
    expect(within(dialog).getByRole("button", { name: "Add server" })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Test connection" }));
    expect(await within(dialog).findByText(/signs you in with your account/)).toBeTruthy();

    fireEvent.click(within(dialog).getByRole("button", { name: "Connect" }));
    expect(openSpy).toHaveBeenCalledWith("about:blank", "magenticx-mcp-oauth", expect.any(String));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", {
        name: "My tools",
        url: "https://tools.example.com/mcp",
      }),
    );
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "r-my-tools", { popup: true }));
  });

  it("makes a test stale when a field changes: Connect goes back to Add server", async () => {
    api.testNewMcpServer.mockResolvedValue({ ok: false, errorCode: "oauth_required", transport: null, tools: [] });
    renderTab(mcpList({ secretsWindow: true }));
    const dialog = await openCustomForm();
    fillCustom(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Test connection" }));
    expect(await within(dialog).findByRole("button", { name: "Connect" })).toBeTruthy();
    fireEvent.change(within(dialog).getByLabelText("URL"), { target: { value: "https://other.example.com/mcp" } });
    expect(within(dialog).getByRole("button", { name: "Add server" })).toBeTruthy();
    expect(within(dialog).queryByText(/signs you in with your account/)).toBeNull();
  });

  it("clears the key the moment it is sent, even when the save fails", async () => {
    api.addMcpServer.mockRejectedValue(new Error("name_taken"));
    renderTab(mcpList({ secretsWindow: true }));
    const dialog = await openCustomForm();
    fillCustom(dialog, { token: "tok_secret" });
    const token = within(dialog).getByLabelText("Authorization token") as HTMLInputElement;
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));
    expect(token.value).toBe("");
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", {
        name: "My tools",
        url: "https://tools.example.com/mcp",
        authorizationToken: "tok_secret",
      }),
    );
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not add My tools" })),
    );
    // The key never reached a toast, nor anything on the page.
    expect(JSON.stringify(toast.mock.calls)).not.toContain("tok_secret");
    expect(document.body.innerHTML).not.toContain("tok_secret");
  });

  it("sends a custom header with its name and value", async () => {
    api.addMcpServer.mockResolvedValue(myTools({ authType: "header", authHeader: "X-Api-Key" }));
    renderTab(mcpList({ secretsWindow: true }));
    const dialog = await openCustomForm();
    fillCustom(dialog);
    fireEvent.click(within(dialog).getByRole("button", { name: "Advanced" }));
    fireEvent.change(within(dialog).getByLabelText("Custom header name"), { target: { value: "X-Api-Key" } });
    fireEvent.change(within(dialog).getByLabelText("Custom header value"), { target: { value: "hv_1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", {
        name: "My tools",
        url: "https://tools.example.com/mcp",
        customHeader: { name: "X-Api-Key", value: "hv_1" },
      }),
    );
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("on the bridge's step_up_required, signs in in a popup and retries the save once", async () => {
    api.addMcpServer.mockRejectedValueOnce(STEP_UP).mockResolvedValueOnce(myTools());
    // The page thinks the window is open; the bridge says it closed.
    renderTab(mcpList({ secretsWindow: true }));
    const dialog = await openCustomForm();
    fillCustom(dialog, { token: "tok_1" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add server" }));
    await waitFor(() =>
      expect(openSpy).toHaveBeenCalledWith("/step-up?popup=1", "magenticx-step-up", expect.any(String)),
    );
    expect(api.addMcpServer).toHaveBeenCalledTimes(1);
    answer({ type: "magenticx:step-up", ok: true });
    await waitFor(() => expect(api.addMcpServer).toHaveBeenCalledTimes(2));
    // The retry carries the same values, held only by that request.
    expect(api.addMcpServer.mock.calls[1]).toEqual(api.addMcpServer.mock.calls[0]);
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "My tools added" })),
    );
  });
});

describe("editing a server", () => {
  it("describes the saved key, never shows it, and can replace or clear it", async () => {
    api.updateMcpServer.mockResolvedValue(myTools({ secret: null, authType: "none" }));
    renderTab(mcpList({ secretsWindow: true }), <Harness startOpen={false} />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "More for My tools" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit My tools" });
    expect(within(dialog).getByText("Saved")).toBeTruthy();
    // Described, not shown: no field holds the saved value.
    expect(dialog.querySelector('input[type="password"]')).toBeNull();

    fireEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    expect((within(dialog).getByLabelText("Authorization token") as HTMLInputElement).value).toBe("");
    fireEvent.click(within(dialog).getByRole("button", { name: "Keep saved" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Clear" }));
    expect(within(dialog).getByText("Cleared on save")).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { authorizationToken: null }),
    );
  });

  it("signs in first when a key change needs it and the window is closed", async () => {
    api.updateMcpServer.mockResolvedValue(myTools());
    renderTab(mcpList({ secretsWindow: false }), <Harness startOpen={false} />);
    fireEvent.keyDown(await screen.findByRole("button", { name: "More for My tools" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog", { name: "Edit My tools" });
    fireEvent.click(within(dialog).getByRole("button", { name: "Replace" }));
    fireEvent.change(within(dialog).getByLabelText("Authorization token"), { target: { value: "new_tok" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    expect(openSpy).toHaveBeenCalledWith("/step-up?popup=1", "magenticx-step-up", expect.any(String));
    expect(api.updateMcpServer).not.toHaveBeenCalled();
    answer({ type: "magenticx:step-up", ok: true });
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "r-my-tools", { authorizationToken: "new_tok" }),
    );
  });
});
