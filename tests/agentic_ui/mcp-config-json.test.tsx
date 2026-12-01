// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Plugins → MCP servers → List · JSON (plan 46 §4.5): the user's servers as
 * the universal `mcp.json`, read-only and coloured, with Copy, Download and
 * the Variables list ("Saved · ends in abcd" only when the bridge says so);
 * Edit JSON with a validity check as you type; Review changes from the
 * bridge's preview (per-server add / change / remove with notes, errors by
 * line, variables still needed in write-only fields); Apply, behind the
 * fresh sign-in when keys are involved. The choice of view is remembered per
 * browser. A key pasted in the file is never shown back.
 */

const { api, toast, download } = vi.hoisted(() => ({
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
  download: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));
vi.mock("@/shared/lib/download", () => ({ triggerBrowserDownload: download }));

import McpServersTab from "@/features/plugins/components/McpServersTab";
import { checkJson, tokenizeJsonLine } from "@/features/plugins/lib/mcpJson";
import type { McpConfigPreview, McpConfigView, McpServersResponse } from "@/shared/lib/types";
import { mcpList } from "./fixtures/mcpServers";

const FILE = `{
  "mcpServers": {
    "notion": {
      "type": "http",
      "url": "https://mcp.notion.com/mcp"
    },
    "my-tools": {
      "type": "http",
      "url": "https://tools.example.com/mcp",
      "headers": { "Authorization": "Bearer \${MY_TOOLS_TOKEN}" }
    }
  }
}`;

const config = (over: Partial<McpConfigView> = {}): McpConfigView => ({
  json: FILE,
  variables: [
    { name: "MY_TOOLS_TOKEN", serverId: "r-my-tools", state: "saved", hint: null, lastUsedAt: null },
    { name: "GITHUB_TOKEN", serverId: "github", state: "missing", hint: null, lastUsedAt: null },
  ],
  ...over,
});

const preview = (over: Partial<McpConfigPreview> = {}): McpConfigPreview => ({
  changes: [
    { server: "github", action: "add", notes: ["Every tool off on every agent; asks first."] },
    { server: "my-tools", action: "change", notes: ["URL changed: it is tested again."] },
    { server: "notion", action: "remove", notes: ["Its sign-in is revoked."] },
  ],
  errors: [],
  needsVariables: [],
  needsStepUp: false,
  ...over,
});

const VIEW_KEY = "mx:plugins:mcp-view";
let openSpy: ReturnType<typeof vi.spyOn>;

function renderTab(list: McpServersResponse = mcpList({ secretsWindow: true })) {
  api.getMcpServers.mockResolvedValue(list);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/plugins?tab=mcp"]}>
        <McpServersTab userId="u1" addOpen={false} onAddOpenChange={vi.fn()} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

async function openJson() {
  fireEvent.click(await screen.findByRole("radio", { name: "JSON" }));
  return screen.findByLabelText("mcp.json", { selector: "pre" });
}

async function openEditor() {
  await openJson();
  fireEvent.click(screen.getByRole("button", { name: "Edit JSON" }));
  return (await screen.findByRole("textbox", { name: "mcp.json" })) as HTMLTextAreaElement;
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset());
  toast.mockReset();
  download.mockReset();
  window.localStorage.removeItem(VIEW_KEY);
  api.getMcpConfig.mockResolvedValue(config());
  api.secretsStepUpUrl.mockImplementation((popup: boolean) => (popup ? "/step-up?popup=1" : "/step-up"));
  openSpy = vi
    .spyOn(window, "open")
    .mockImplementation(() => ({ closed: false, close: vi.fn(), location: { href: "" } }) as unknown as Window);
});

afterEach(() => {
  openSpy.mockRestore();
});

describe("the JSON view", () => {
  it("switches List · JSON and remembers the choice in this browser", async () => {
    const first = renderTab();
    expect(await screen.findByRole("radio", { name: "List" })).toHaveAttribute("aria-checked", "true");
    const code = await openJson();
    expect(code.textContent).toContain('"mcpServers"');
    expect(code.textContent).toContain("${MY_TOOLS_TOKEN}");
    expect(window.localStorage.getItem(VIEW_KEY)).toBe("json");
    first.unmount();

    renderTab();
    expect(await screen.findByRole("radio", { name: "JSON" })).toHaveAttribute("aria-checked", "true");
    expect(await screen.findByLabelText("mcp.json", { selector: "pre" })).toBeTruthy();
  });

  it("lists the variables: saved or not, the hint only when the bridge sends it", async () => {
    api.getMcpConfig.mockResolvedValue(
      config({
        variables: [
          { name: "MY_TOOLS_TOKEN", serverId: "r-my-tools", state: "saved", hint: "abcd", lastUsedAt: null },
          { name: "OTHER_KEY", serverId: "r-other", state: "saved", hint: null, lastUsedAt: null },
          { name: "GITHUB_TOKEN", serverId: "github", state: "missing", hint: null, lastUsedAt: null },
        ],
      }),
    );
    renderTab();
    await openJson();
    const vars = screen.getByRole("region", { name: "Variables" });
    expect(within(vars).getByText("Saved · ends in abcd")).toBeTruthy();
    expect(within(vars).getByText("Saved")).toBeTruthy();
    expect(within(vars).getByText("Not set")).toBeTruthy();
    expect(within(vars).getByText("${GITHUB_TOKEN}")).toBeTruthy();
  });

  it("copies the file and downloads it as mcp.json", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderTab();
    await openJson();
    fireEvent.click(screen.getByRole("button", { name: "Copy" }));
    expect(writeText).toHaveBeenCalledWith(FILE);
    expect(await screen.findByText("Copied")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Download mcp.json" }));
    expect(download).toHaveBeenCalledWith(expect.any(Blob), "mcp.json");
    const blob = download.mock.calls[0][0] as Blob;
    expect(await blob.text()).toBe(FILE);
    expect(blob.type).toBe("application/json");
  });

  it("shows a skeleton while loading and a retry when the file can't load", async () => {
    let fail!: (error: Error) => void;
    api.getMcpConfig.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    renderTab();
    fireEvent.click(await screen.findByRole("radio", { name: "JSON" }));
    expect(await screen.findByLabelText("Loading mcp.json")).toBeTruthy();
    await act(async () => fail(new Error("boom")));
    expect(await screen.findByText("Couldn't load mcp.json.")).toBeTruthy();
    api.getMcpConfig.mockResolvedValue(config());
    fireEvent.click(screen.getByRole("button", { name: /try again/i }));
    expect(await screen.findByLabelText("mcp.json", { selector: "pre" })).toBeTruthy();
  });
});

describe("editing mcp.json", () => {
  it("checks the JSON as you type and says where it breaks", async () => {
    renderTab();
    const editor = await openEditor();
    expect(editor.value).toBe(FILE);
    expect(screen.getByText("Valid JSON")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Review changes" })).not.toBeDisabled();

    fireEvent.change(editor, { target: { value: '{\n  "mcpServers": {\n    "x": }\n}' } });
    expect(screen.getByText(/^Line 3, column \d+: /)).toBeTruthy();
    expect(editor).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByRole("button", { name: "Review changes" })).toBeDisabled();

    fireEvent.change(editor, { target: { value: "[1, 2]" } });
    expect(screen.getByText(/must be one JSON object/)).toBeTruthy();
  });

  it("reviews per server, then applies in one request", async () => {
    api.previewMcpConfig.mockResolvedValue(preview());
    api.applyMcpConfig.mockResolvedValue(config());
    renderTab();
    const editor = await openEditor();
    const edited = FILE.replace("tools.example.com", "tools2.example.com");
    fireEvent.change(editor, { target: { value: edited } });
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    await waitFor(() => expect(api.previewMcpConfig).toHaveBeenCalledWith("u1", edited));

    const changes = await screen.findByRole("region", { name: "Changes" });
    const rows = within(changes).getAllByRole("listitem").filter((li) => li.parentElement?.parentElement === changes);
    expect(rows).toHaveLength(3);
    expect(within(changes).getByText("github")).toBeTruthy();
    expect(within(changes).getByText("Added")).toBeTruthy();
    expect(within(changes).getByText("Changed")).toBeTruthy();
    expect(within(changes).getByText("Removed")).toBeTruthy();
    expect(within(changes).getByText("Its sign-in is revoked.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(api.applyMcpConfig).toHaveBeenCalledWith("u1", edited, {}));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "mcp.json applied", description: "1 added · 1 changed · 1 removed" }),
      ),
    );
    // Back on the read-only view.
    expect(await screen.findByLabelText("mcp.json", { selector: "pre" })).toBeTruthy();
    expect(openSpy).not.toHaveBeenCalled();
  });

  it("lists errors by line and applies nothing", async () => {
    api.previewMcpConfig.mockResolvedValue(
      preview({
        changes: [],
        errors: [
          { line: 4, message: "Local servers can't run in the cloud: use the server's remote URL" },
          { line: null, message: "More than 20 servers." },
        ],
      }),
    );
    renderTab();
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    const problems = await screen.findByRole("alert", { name: "Problems in mcp.json" });
    expect(within(problems).getByText("Line 4")).toBeTruthy();
    expect(within(problems).getByText(/Local servers can't run in the cloud/)).toBeTruthy();
    expect(within(problems).getByText("File")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Back to editing" }));
    expect(await screen.findByRole("textbox", { name: "mcp.json" })).toBeTruthy();
    expect(api.applyMcpConfig).not.toHaveBeenCalled();
  });

  it("asks for missing variables in write-only fields and sends only the ones filled", async () => {
    api.previewMcpConfig.mockResolvedValue(preview({ needsVariables: ["GITHUB_TOKEN", "LINEAR_KEY"] }));
    api.applyMcpConfig.mockResolvedValue(config());
    renderTab();
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    const github = (await screen.findByLabelText("${GITHUB_TOKEN}")) as HTMLInputElement;
    expect(github.type).toBe("password");
    expect((screen.getByLabelText("${LINEAR_KEY}") as HTMLInputElement).type).toBe("password");
    fireEvent.change(github, { target: { value: "ghp_value" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(api.applyMcpConfig).toHaveBeenCalledWith("u1", FILE, { GITHUB_TOKEN: "ghp_value" }),
    );
    // The value went with that one request; nothing on the page holds it.
    await waitFor(() => expect(document.body.innerHTML).not.toContain("ghp_value"));
  });

  it("signs in first when applying changes keys and the window is closed", async () => {
    api.previewMcpConfig.mockResolvedValue(preview({ needsStepUp: true }));
    api.applyMcpConfig.mockResolvedValue(config());
    renderTab(mcpList({ secretsWindow: false }));
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(await screen.findByText(/Microsoft asks you to confirm it's you first/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(openSpy).toHaveBeenCalledWith("/step-up?popup=1", "magenticx-step-up", expect.any(String));
    expect(api.applyMcpConfig).not.toHaveBeenCalled();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: { type: "magenticx:step-up", ok: true },
          origin: window.location.origin,
        }),
      );
    });
    await waitFor(() => expect(api.applyMcpConfig).toHaveBeenCalledTimes(1));
  });

  it("never shows a pasted key back: the review lists servers and notes only", async () => {
    const pasted = FILE.replace("${MY_TOOLS_TOKEN}", "ghp_pastedsecret123");
    api.previewMcpConfig.mockResolvedValue(
      preview({
        changes: [
          {
            server: "my-tools",
            action: "change",
            notes: ["The pasted key is moved into your store as ${MY_TOOLS_AUTHORIZATION}."],
          },
        ],
        needsStepUp: true,
      }),
    );
    renderTab();
    const editor = await openEditor();
    fireEvent.change(editor, { target: { value: pasted } });
    fireEvent.click(screen.getByRole("button", { name: "Review changes" }));
    expect(await screen.findByText(/moved into your store/)).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("ghp_pastedsecret123");
    // Cancel from the editor drops the draft with the key in it.
    fireEvent.click(screen.getByRole("button", { name: "Back to editing" }));
    fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(await screen.findByLabelText("mcp.json", { selector: "pre" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Edit JSON" }));
    expect(((await screen.findByRole("textbox", { name: "mcp.json" })) as HTMLTextAreaElement).value).toBe(FILE);
  });
});

describe("the JSON helpers", () => {
  it("colours keys, strings, literals and punctuation, and keeps every character", () => {
    const line = '  "url": "https://x.example/mcp", "n": 3, "ok": true,';
    const tokens = tokenizeJsonLine(line);
    expect(tokens.map((t) => t.text).join("")).toBe(line);
    expect(tokens.find((t) => t.text === '"url"')?.kind).toBe("key");
    expect(tokens.find((t) => t.text === '"https://x.example/mcp"')?.kind).toBe("string");
    expect(tokens.find((t) => t.text === "3")?.kind).toBe("scalar");
    expect(tokens.find((t) => t.text === "true")?.kind).toBe("scalar");
    expect(tokens.find((t) => t.text === ":")?.kind).toBe("punct");
  });

  it("reads where JSON breaks, and asks for one object", () => {
    expect(checkJson(FILE)).toEqual({ ok: true });
    expect(checkJson("  ")).toMatchObject({ ok: false, message: "The file is empty." });
    const broken = checkJson('{\n  "a": 1,\n}');
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.line).toBe(3);
    expect(checkJson("null")).toMatchObject({ ok: false, line: 1 });
  });
});
