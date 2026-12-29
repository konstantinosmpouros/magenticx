// @vitest-environment happy-dom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Adding connectors (plans 46, 51 and 58): from a Browse row or a connector's
 * page (add at once, add with a key, sign in), "Add → Connector by URL" (the
 * sign-in detected when the URL field is left, the key field only for an
 * API-key server, a custom header under Advanced, a check that says why it
 * failed), write-only key fields that are cleared the moment the form is
 * sent, the fresh sign-in (step-up) a key write may need — first when the
 * window is known to be closed, else on the bridge's 403, retried once — and
 * Edit and the key dialog of a saved server.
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
import type { McpServersResponse, McpTestResult } from "@/shared/lib/types";
import { catalogueEntry, mcpList, myTools, notion, server, tool } from "./fixtures/mcpServers";
import { findRow, getRow, queryRow, renderPluginsPage } from "./fixtures/pluginsPage";

const STEP_UP = new ApiError("Confirm it's you", {
  status: 403,
  detailObject: { code: "step_up_required", message: "Confirm it's you" },
});

const checked = (over: Partial<McpTestResult>): McpTestResult => ({
  ok: false,
  errorCode: null,
  transport: null,
  tools: [],
  latencyMs: null,
  authHint: null,
  ...over,
});

function renderAt(path: string, list: McpServersResponse = mcpList()) {
  api.getMcpServers.mockResolvedValue(list);
  return renderPluginsPage(path, ws);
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

async function openNewServer() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "Add" }), { key: "Enter" });
  fireEvent.click(await screen.findByRole("menuitem", { name: "Connector by URL" }));
  return screen.findByRole("dialog", { name: "New connector" });
}

/** Type the URL and leave the field: the sign-in is checked. */
function enterUrl(dialog: HTMLElement, url = "https://tools.example.com/mcp") {
  const field = within(dialog).getByLabelText("URL");
  fireEvent.change(field, { target: { value: url } });
  fireEvent.blur(field);
}

function chooseAuth(dialog: HTMLElement, label: "Sign in" | "API key" | "None") {
  fireEvent.click(within(within(dialog).getByRole("radiogroup", { name: "How it signs in" })).getByRole("radio", { name: label }));
}

let openSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  localStorage.clear();
  api.getPlatformSkills.mockResolvedValue([]);
  api.searchCatalogue.mockResolvedValue({ results: [], total: 0, limit: 6, offset: 0, remoteEnabled: true });
  api.testNewMcpServer.mockResolvedValue(checked({ ok: true, transport: "streamable_http", authHint: "none" }));
  api.secretsStepUpUrl.mockImplementation((popup: boolean) => (popup ? "/step-up?popup=1" : "/step-up"));
  openSpy = vi.spyOn(window, "open").mockImplementation(() => fakePopup());
});

afterEach(() => {
  openSpy.mockRestore();
});

describe("Browse", () => {
  it("lists every connector we know, whichever way it is let in, once in each of its categories", async () => {
    renderAt("/plugins");
    const popular = await screen.findByRole("region", { name: "Most popular" });
    expect(within(popular).getAllByRole("article").map((row) => row.getAttribute("aria-label"))).toEqual(["GitHub", "Linear", "Stripe"]);
    expect(within(getRow("GitHub")).getByRole("button", { name: "Add GitHub" })).toBeTruthy();
    // One signed in to with an account says so on its button.
    expect(within(getRow("Stripe")).getByRole("button", { name: "Connect Stripe" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Developer tools" })).getByRole("article", { name: "Weather" })).toBeTruthy();
  });

  it("searches by name, description or tool, and counts the results", async () => {
    renderAt("/plugins?q=forecast");
    expect(await findRow("Weather")).toBeTruthy();
    expect(queryRow("GitHub")).toBeNull();
    expect(screen.getByRole("heading", { name: "Browse 1" })).toBeTruthy();
    expect(within(screen.getByRole("tab", { name: /^Connectors/ })).getByText("1")).toBeTruthy();
  });

  it("adds a keyless server in one step", async () => {
    api.addMcpServer.mockResolvedValue(server({ id: "weather", kind: "catalogue", catalogueId: "weather", name: "Weather" }));
    renderAt("/plugins");
    fireEvent.click(within(await findRow("Weather")).getByRole("button", { name: "Add Weather" }));
    await waitFor(() => expect(api.addMcpServer).toHaveBeenCalledWith("u1", { catalogueId: "weather" }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Weather added" })));
  });

  it("asks for a key, signs in first when the window is closed, then saves the key", async () => {
    const linear = server({ id: "linear", kind: "catalogue", catalogueId: "linear", name: "Linear", authType: "token" });
    api.addMcpServer.mockResolvedValue(linear);
    api.updateMcpServer.mockResolvedValue({ ...linear, secret: { state: "saved", hint: null, createdAt: null, lastUsedAt: null, usesToday: null } });
    renderAt("/plugins");
    fireEvent.click(within(await findRow("Linear")).getByRole("button", { name: "Add Linear" }));
    const dialog = await screen.findByRole("dialog", { name: "Connect Linear" });
    const key = within(dialog).getByLabelText("API key") as HTMLInputElement;
    expect(key.type).toBe("password");
    fireEvent.change(key, { target: { value: "lin_secret" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Connect" }));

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

  it("connects a connector from its dialog: adds it and opens the provider in the popup of the same click", async () => {
    const stripe = notion({ id: "stripe", catalogueId: "stripe", name: "Stripe" });
    api.addMcpServer.mockResolvedValue(stripe);
    api.startMcpOAuth.mockResolvedValue("https://connect.stripe.com/oauth?x=1");
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    fireEvent.click(within(await findRow("Stripe")).getByRole("button", { name: "Connect Stripe" }));
    // First what it will do; nothing is added and no window opens until Continue.
    const dialog = await screen.findByRole("dialog", { name: "Connect Stripe" });
    expect(within(dialog).getByText("Agents ask before they use it, by your approval mode.")).toBeTruthy();
    expect(openSpy).not.toHaveBeenCalled();
    expect(api.addMcpServer).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Continue to Stripe" }));
    const popup = openSpy.mock.results[0]?.value as Window;
    expect(openSpy).toHaveBeenCalledWith("about:blank", "magenticx-mcp-oauth", expect.any(String));
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "stripe", { popup: true }));
    await waitFor(() => expect(popup.location.href).toBe("https://connect.stripe.com/oauth?x=1"));
    expect(await screen.findByText("Finish signing in to Stripe in the window that opened.")).toBeTruthy();

    answer({ type: "magenticx:mcp-oauth", server_id: "stripe", ok: true, error_code: null });
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Connected to Stripe" })),
    );
  });

  it("goes on to the repositories after a sign-in that leaves them to be picked, in place of saying it is ready", async () => {
    const page = "https://github.com/apps/magenticx/installations/new";
    const entry = catalogueEntry({ id: "github", name: "GitHub", authType: "oauth", reviewed: true, repositoriesUrl: page });
    api.addMcpServer.mockResolvedValue(notion({ id: "github", catalogueId: "github", name: "GitHub" }));
    api.startMcpOAuth.mockResolvedValue("https://github.com/login/oauth/authorize?x=1");
    renderAt("/plugins", mcpList({ servers: [], catalogue: [entry], secretsWindow: true }));
    fireEvent.click(within(await findRow("GitHub")).getByRole("button", { name: "Connect GitHub" }));
    fireEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Continue to GitHub" }));
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalled());
    await screen.findByText("Finish signing in to GitHub in the window that opened.");
    answer({ type: "magenticx:mcp-oauth", server_id: "github", ok: true, error_code: null });
    const dialog = await screen.findByRole("dialog", { name: "One more step" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(within(dialog).getByRole("link", { name: "Choose repositories" })).toHaveAttribute("href", page);
    expect(toast).not.toHaveBeenCalledWith(expect.objectContaining({ title: "Connected to GitHub" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("a server whose key is optional", () => {
  const exaKey = { header: "x-api-key", optional: true, url: "https://dashboard.exa.ai/api-keys" };
  const withExa = (over: Partial<McpServersResponse> = {}) =>
    mcpList({
      catalogue: [
        ...mcpList().catalogue,
        catalogueEntry({ id: "exa", name: "Exa", authType: "token", key: exaKey, description: "Web search", logoHost: "exa.ai" }),
      ],
      ...over,
    });
  const exa = server({ id: "exa", kind: "catalogue", catalogueId: "exa", name: "Exa", key: exaKey });

  it("is added from its card without a key and without a sign-in", async () => {
    api.addMcpServer.mockResolvedValue(exa);
    renderAt("/plugins", withExa());
    const card = await findRow("Exa");
    fireEvent.click(within(card).getByRole("button", { name: "Add Exa" }));
    await waitFor(() => expect(api.addMcpServer).toHaveBeenCalledWith("u1", { catalogueId: "exa" }));
    expect(openSpy).not.toHaveBeenCalled();
    expect(api.updateMcpServer).not.toHaveBeenCalled();
  });

  it("takes a key from its page, behind the sign-in", async () => {
    api.addMcpServer.mockResolvedValue(exa);
    api.updateMcpServer.mockResolvedValue({ ...exa, authType: "header", authHeader: "x-api-key" });
    renderAt("/plugins/mcp/exa", withExa());
    fireEvent.click(await screen.findByRole("button", { name: "Use a key" }));
    const dialog = await screen.findByRole("dialog", { name: "Connect Exa" });
    expect(within(dialog).getByText(/A key is optional/)).toBeTruthy();
    expect(within(dialog).getByText("x-api-key")).toBeTruthy();
    const link = within(dialog).getByRole("link", { name: /Get your Exa key/ });
    expect(link).toHaveAttribute("href", "https://dashboard.exa.ai/api-keys");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link.getAttribute("rel")).toContain("noopener");
    expect(within(dialog).getByRole("button", { name: "Add without a key" })).toBeTruthy();

    fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: "exa_secret" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Connect" }));
    expect(openSpy).toHaveBeenCalledWith("/step-up?popup=1", "magenticx-step-up", expect.any(String));
    answer({ type: "magenticx:step-up", ok: true });
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "exa", { authorizationToken: "exa_secret" }),
    );
  });

  it("offers Add key in its page's menu while it runs keyless", async () => {
    api.updateMcpServer.mockResolvedValue(exa);
    renderAt("/plugins/mcp/exa", withExa({ servers: [exa], secretsWindow: true }));
    fireEvent.keyDown(await screen.findByRole("button", { name: "More for Exa" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Add key" }));
    const dialog = await screen.findByRole("dialog", { name: "Exa key" });
    fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: "exa_secret" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save key" }));
    await waitFor(() =>
      expect(api.updateMcpServer).toHaveBeenCalledWith("u1", "exa", { authorizationToken: "exa_secret" }),
    );
  });
});

describe("Add → Connector by URL", () => {
  it("asks for the URL first, the name optional, the key only for an API-key server", async () => {
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    const dialog = await openNewServer();
    expect(within(dialog).getByLabelText("URL")).toBeTruthy();
    expect(within(dialog).getByLabelText(/Name/)).toBeTruthy();
    expect(within(dialog).queryByLabelText("API key")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Add connector" })).toBeDisabled();

    chooseAuth(dialog, "API key");
    const key = within(dialog).getByLabelText("API key") as HTMLInputElement;
    expect(key.type).toBe("password");
    expect(key.autocomplete).toBe("new-password");
    expect(within(dialog).queryByLabelText("Custom header name")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Advanced" }));
    expect(within(dialog).getByLabelText("Custom header name")).toBeTruthy();
    expect((within(dialog).getByLabelText("Custom header value") as HTMLInputElement).type).toBe("password");
  });

  it("hints at https:// without blocking (the bridge has the real rules)", async () => {
    renderAt("/plugins");
    const dialog = await openNewServer();
    fireEvent.change(within(dialog).getByLabelText("URL"), { target: { value: "http://localhost:8080" } });
    expect(within(dialog).getByText(/Use the server's https:\/\/ address/)).toBeTruthy();
  });

  it("detects how the server signs in when the URL field is left, with no credential sent", async () => {
    api.testNewMcpServer.mockResolvedValue(checked({ errorCode: "oauth_required", authHint: "oauth" }));
    renderAt("/plugins");
    const dialog = await openNewServer();
    enterUrl(dialog);
    await waitFor(() =>
      expect(api.testNewMcpServer).toHaveBeenCalledWith("u1", {
        name: "tools.example.com",
        url: "https://tools.example.com/mcp",
      }),
    );
    expect(await within(dialog).findByText("Detected")).toBeTruthy();
    expect(within(dialog).getByRole("radio", { name: "Sign in" })).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).getByRole("button", { name: "Add and sign in" })).toBeTruthy();
    // Leaving the field again on the same address checks nothing new.
    fireEvent.blur(within(dialog).getByLabelText("URL"));
    expect(api.testNewMcpServer).toHaveBeenCalledTimes(1);
  });

  it("keeps the user's own choice over what is detected, and forgets a detection when the URL changes", async () => {
    let finish!: (result: McpTestResult) => void;
    api.testNewMcpServer.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    renderAt("/plugins");
    const dialog = await openNewServer();
    enterUrl(dialog);
    expect(within(dialog).getByText("Checking the address")).toBeTruthy();
    chooseAuth(dialog, "API key");
    await act(async () => finish(checked({ errorCode: "oauth_required", authHint: "oauth" })));
    expect(within(dialog).getByRole("radio", { name: "API key" })).toHaveAttribute("aria-checked", "true");
    expect(within(dialog).queryByText("Detected")).toBeNull();
  });

  it("adds a server that signs in, then opens its sign-in in the popup of the same click", async () => {
    api.testNewMcpServer.mockResolvedValue(checked({ errorCode: "oauth_required", authHint: "oauth" }));
    const added = server({ id: "r-tools", name: "tools.example.com", authType: "oauth", oauth: { state: "connect_needed" } });
    api.addMcpServer.mockResolvedValue(added);
    api.startMcpOAuth.mockResolvedValue("https://auth.example.com/authorize?y=2");
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    const dialog = await openNewServer();
    enterUrl(dialog);
    fireEvent.click(await within(dialog).findByRole("button", { name: "Add and sign in" }));
    expect(openSpy).toHaveBeenCalledWith("about:blank", "magenticx-mcp-oauth", expect.any(String));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", { name: "tools.example.com", url: "https://tools.example.com/mcp" }),
    );
    await waitFor(() => expect(api.startMcpOAuth).toHaveBeenCalledWith("u1", "r-tools", { popup: true }));
  });

  it("lists the tools a keyless server answered with", async () => {
    api.testNewMcpServer.mockResolvedValue(
      checked({
        ok: true,
        transport: "streamable_http",
        authHint: "none",
        tools: [tool("lookup"), tool("delete_all", { readOnly: false, destructive: true })],
      }),
    );
    renderAt("/plugins");
    const dialog = await openNewServer();
    enterUrl(dialog);
    expect(await within(dialog).findByText("Found 2 tools")).toBeTruthy();
    const tools = within(dialog).getByRole("list", { name: "Tools found" });
    expect(within(tools).getByText("lookup")).toBeTruthy();
    expect(within(tools).getByText("Read-only")).toBeTruthy();
    expect(within(tools).getByText("Changes data")).toBeTruthy();
  });

  it.each([
    ["unreachable", /Couldn't reach the server/],
    ["address_not_allowed", /That address isn't allowed/],
    ["not_mcp", /isn't an MCP server/],
    ["too_many_tools", /more tools than we allow/],
    ["bad_tool_names", /tool names aren't allowed/],
    ["timeout", /took too long/],
  ])("says why a check failed: %s", async (code, text) => {
    api.testNewMcpServer.mockResolvedValue(checked({ errorCode: code as McpTestResult["errorCode"] }));
    renderAt("/plugins");
    const dialog = await openNewServer();
    enterUrl(dialog);
    expect(await within(dialog).findByText(text)).toBeTruthy();
  });

  it("clears the key the moment it is sent, even when the save fails", async () => {
    api.testNewMcpServer.mockResolvedValue(checked({ errorCode: "sign_in_failed", authHint: "key" }));
    api.addMcpServer.mockRejectedValue(new Error("name_taken"));
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    const dialog = await openNewServer();
    fireEvent.change(within(dialog).getByLabelText(/Name/), { target: { value: "My tools" } });
    enterUrl(dialog);
    const token = (await within(dialog).findByLabelText("API key")) as HTMLInputElement;
    fireEvent.change(token, { target: { value: "tok_secret" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add connector" }));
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
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    const dialog = await openNewServer();
    enterUrl(dialog);
    chooseAuth(dialog, "API key");
    fireEvent.click(within(dialog).getByRole("button", { name: "Advanced" }));
    fireEvent.change(within(dialog).getByLabelText("Custom header name"), { target: { value: "X-Api-Key" } });
    fireEvent.change(within(dialog).getByLabelText("Custom header value"), { target: { value: "hv_1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add connector" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", {
        name: "tools.example.com",
        url: "https://tools.example.com/mcp",
        customHeader: { name: "X-Api-Key", value: "hv_1" },
      }),
    );
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("sends no key once None is chosen", async () => {
    api.addMcpServer.mockResolvedValue(myTools({ authType: "none" }));
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    const dialog = await openNewServer();
    enterUrl(dialog);
    chooseAuth(dialog, "API key");
    fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: "typed" } });
    chooseAuth(dialog, "None");
    fireEvent.click(within(dialog).getByRole("button", { name: "Add connector" }));
    await waitFor(() =>
      expect(api.addMcpServer).toHaveBeenCalledWith("u1", { name: "tools.example.com", url: "https://tools.example.com/mcp" }),
    );
  });

  it("on the bridge's step_up_required, signs in in a popup and retries the save once", async () => {
    api.addMcpServer.mockRejectedValueOnce(STEP_UP).mockResolvedValueOnce(myTools());
    // The page thinks the window is open; the bridge says it closed.
    renderAt("/plugins", mcpList({ secretsWindow: true }));
    const dialog = await openNewServer();
    enterUrl(dialog);
    chooseAuth(dialog, "API key");
    fireEvent.change(within(dialog).getByLabelText("API key"), { target: { value: "tok_1" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add connector" }));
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
  async function openEdit() {
    fireEvent.keyDown(await screen.findByRole("button", { name: "More for My tools" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit" }));
    return screen.findByRole("dialog", { name: "Edit My tools" });
  }

  it("describes the saved key, never shows it, and can replace or clear it", async () => {
    api.updateMcpServer.mockResolvedValue(myTools({ secret: null, authType: "none" }));
    renderAt("/plugins/mcp/r-my-tools", mcpList({ secretsWindow: true }));
    const dialog = await openEdit();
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
    renderAt("/plugins/mcp/r-my-tools", mcpList({ secretsWindow: false }));
    const dialog = await openEdit();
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
