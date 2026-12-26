// @vitest-environment happy-dom
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Custom model servers (plan 47 §3.12) in Settings → Providers: the
 * new provider fields parse (and a malformed model is dropped, not the list);
 * a server's row shows its address and the models that need a context window,
 * and a typed window ("128k") is sent; Add checks the address before
 * anything is sent and shows the bridge's refusal in the field; Edit sends
 * only what changed; Remove waits for the confirmation; and a custom server's
 * models sit in the picker under the server's own name.
 */

const { api, toast } = vi.hoisted(() => ({
  api: {
    getProviders: vi.fn(),
    saveProviderKey: vi.fn(),
    testProvider: vi.fn(),
    setProviderEnabled: vi.fn(),
    removeProvider: vi.fn(),
    getProviderModels: vi.fn(),
    getAgentModelChoice: vi.fn(),
    createCustomServer: vi.fn(),
    updateCustomServer: vi.fn(),
    setCustomServerModelContext: vi.fn(),
    removeCustomServer: vi.fn(),
    secretsStepUpUrl: vi.fn(() => "/api/v1/auth/oidc/login?reauth=true&purpose=secrets&popup=1"),
  },
  toast: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));

import ProvidersTab from "@/features/settings/components/profile_parts/ProvidersTab";
import {
  modelsNeedingContext,
  parseContextWindow,
  providerFactsLine,
  providerRowActions,
} from "@/features/settings/lib/providerRows";
import { ApiError } from "@/shared/lib/http";
import { providerName } from "@/shared/lib/providers";
import { ProviderSchema } from "@/shared/lib/schemas";
import { ModelPicker } from "@/shared/ui/model-picker";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { Provider, ProviderModelGroup } from "@/shared/lib/types";

const SERVER_ID = "custom-0123456789abcdef";
const PROVIDER_ID = `endpoint:${SERVER_ID}`;

const server = (extra: Partial<Provider> = {}): Provider => ({
  id: PROVIDER_ID,
  name: "Team vLLM",
  kind: "custom",
  needsKey: true,
  state: "active",
  brokenReason: null,
  validatedAt: "2026-12-03T10:00:00Z",
  lastCheckedAt: null,
  modelCount: 3,
  keyHint: null,
  createdAt: null,
  baseUrl: "https://llm.example.com/v1",
  baseUrlHost: "llm.example.com",
  serverModels: [
    { id: "meta-llama/Llama-3.3-70B-Instruct", contextWindow: 131072, contextSource: "server" },
    { id: "qwen3-coder", contextWindow: null, contextSource: null },
    { id: "mistral-small", contextWindow: null, contextSource: null },
  ],
  ...extra,
});

const OPENAI: Provider = {
  id: "openai",
  name: "OpenAI",
  kind: "builtin",
  needsKey: true,
  state: "active",
  brokenReason: null,
  validatedAt: "2026-12-03T10:00:00Z",
  lastCheckedAt: null,
  modelCount: 42,
  keyHint: null,
  createdAt: null,
};

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.clearAllMocks();
  api.getProviderModels.mockResolvedValue([]);
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderTab(list: Provider[]) {
  api.getProviders.mockResolvedValue(list);
  return render(
    <QueryClientProvider client={client()}>
      <TooltipProvider>
        <MemoryRouter>
          <ProvidersTab userId="u1" />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const row = () => document.querySelector(`[data-provider="${PROVIDER_ID}"]`) as HTMLElement;

async function openMenu() {
  fireEvent.keyDown(await screen.findByRole("button", { name: "More for Team vLLM" }), { key: "Enter" });
  return screen.findByRole("menu");
}

describe("the custom server contract", () => {
  it("parses the new fields and drops a malformed model, not the list", () => {
    const parsed = ProviderSchema.parse({
      ...server(),
      serverModels: [
        { id: "good", contextWindow: 8192, contextSource: "user" },
        { contextWindow: 1 },
        { id: "odd", contextWindow: -5, contextSource: "somewhere" },
      ],
    });
    expect(parsed.kind).toBe("custom");
    expect(parsed.baseUrlHost).toBe("llm.example.com");
    expect(parsed.serverModels).toEqual([
      { id: "good", contextWindow: 8192, contextSource: "user" },
      { id: "odd", contextWindow: null, contextSource: null },
    ]);
  });

  it("reads a provider without the new fields as before", () => {
    const parsed = ProviderSchema.parse(OPENAI);
    expect(parsed.kind).toBe("builtin");
    expect(parsed.serverModels ?? null).toBeNull();
  });

  it("offers Edit and Add key on a keyless server, and names an unknown one plainly", () => {
    expect(providerRowActions(server({ needsKey: false })).map((a) => a.label)).toEqual([
      "Test connection",
      "Edit",
      "Add key",
      "Remove",
    ]);
    expect(providerRowActions(server()).map((a) => a.id)).toEqual(["test", "edit", "replace", "remove"]);
    expect(providerFactsLine(server())).toBe("llm.example.com · 3 models · tested Dec 3");
    expect(modelsNeedingContext(server()).map((m) => m.id)).toEqual(["qwen3-coder", "mistral-small"]);
    expect(providerName([], PROVIDER_ID)).toBe("Custom server");
  });

  it("reads typed context windows", () => {
    expect(parseContextWindow("131072")).toBe(131072);
    expect(parseContextWindow("131,072")).toBe(131072);
    expect(parseContextWindow("128k")).toBe(128000);
    expect(parseContextWindow("1M")).toBe(1_000_000);
    expect(parseContextWindow("12")).toBeNull();
    expect(parseContextWindow("lots")).toBeNull();
    expect(parseContextWindow("8.5")).toBeNull();
  });
});

describe("Custom servers in Settings → Providers", () => {
  it("ends the list with an Add row, even without servers", async () => {
    renderTab([OPENAI]);
    const list = await screen.findByRole("list", { name: "Custom servers" });
    expect(within(list).getByRole("button", { name: "Add a custom server" })).toBeInTheDocument();
  });

  it("enters a missing context window from the row", async () => {
    const saved = server({
      serverModels: [
        { id: "meta-llama/Llama-3.3-70B-Instruct", contextWindow: 131072, contextSource: "server" },
        { id: "qwen3-coder", contextWindow: 128000, contextSource: "user" },
        { id: "mistral-small", contextWindow: null, contextSource: null },
      ],
    });
    api.setCustomServerModelContext.mockResolvedValue(saved);
    renderTab([OPENAI, server()]);
    await waitFor(() => expect(row()).toBeTruthy());
    api.getProviders.mockResolvedValue([OPENAI, saved]);
    expect(within(row()).getByText(/llm\.example\.com/)).toBeInTheDocument();
    fireEvent.click(within(row()).getByRole("button", { name: /2 models need a context window/ }));
    const form = await within(row()).findByRole("form", { name: "Context window of qwen3-coder" });
    fireEvent.change(within(form).getByRole("textbox"), { target: { value: "128k" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.setCustomServerModelContext).toHaveBeenCalledWith("u1", SERVER_ID, "qwen3-coder", 128000),
    );
    await waitFor(() =>
      expect(within(row()).getByRole("button", { name: /1 model needs a context window/ })).toBeInTheDocument(),
    );
  });

  it("refuses a window it cannot read without sending it", async () => {
    renderTab([server()]);
    await waitFor(() => expect(row()).toBeTruthy());
    fireEvent.click(within(row()).getByRole("button", { name: /2 models need a context window/ }));
    const form = await within(row()).findByRole("form", { name: "Context window of mistral-small" });
    fireEvent.change(within(form).getByRole("textbox"), { target: { value: "big" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByRole("alert")).toHaveTextContent(/whole number of tokens/);
    expect(api.setCustomServerModelContext).not.toHaveBeenCalled();
  });

  it("adds a server in the row: checks the address first, shows the bridge's refusal, then saves", async () => {
    renderTab([OPENAI]);
    fireEvent.click(await screen.findByRole("button", { name: "Add a custom server" }));
    const form = await screen.findByRole("form", { name: "Add a custom server" });
    fireEvent.click(within(form).getByRole("button", { name: "Name" }));
    fireEvent.change(within(form).getByLabelText(/Name/), { target: { value: "Home Ollama" } });
    fireEvent.change(within(form).getByLabelText("Base URL"), { target: { value: "ftp://10.0.0.5:11434/v1" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText("Use an http:// or https:// address.")).toBeInTheDocument();
    expect(api.createCustomServer).not.toHaveBeenCalled();

    api.createCustomServer.mockRejectedValueOnce(
      new ApiError("Private and local addresses can't be used.", {
        status: 422,
        detailObject: { code: "custom_server_url_invalid", message: "Private and local addresses can't be used." },
      }),
    );
    fireEvent.change(within(form).getByLabelText("Base URL"), { target: { value: "https://ollama.local/v1" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText("Private and local addresses can't be used.")).toBeInTheDocument();

    const added = server({ name: "Home Ollama", needsKey: false, state: "validated", baseUrlHost: "ollama.example.org" });
    api.createCustomServer.mockResolvedValueOnce(added);
    api.getProviders.mockResolvedValue([OPENAI, added]);
    fireEvent.change(within(form).getByLabelText("Base URL"), { target: { value: "https://ollama.example.org/v1" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.createCustomServer).toHaveBeenLastCalledWith("u1", {
        name: "Home Ollama",
        baseUrl: "https://ollama.example.org/v1",
      }),
    );
    await waitFor(() => expect(screen.queryByRole("form", { name: "Add a custom server" })).toBeNull());
    await waitFor(() => expect(within(row()).getByText("Home Ollama")).toBeInTheDocument());
  });

  it("names an unnamed server after its host, sends the key and clears it from the field", async () => {
    api.createCustomServer.mockResolvedValue(server());
    renderTab([]);
    fireEvent.click(await screen.findByRole("button", { name: "Add a custom server" }));
    const form = await screen.findByRole("form", { name: "Add a custom server" });
    fireEvent.change(within(form).getByLabelText("Base URL"), { target: { value: "https://llm.example.com/v1" } });
    expect(within(form).queryByLabelText(/API key/)).toBeNull();
    fireEvent.click(within(form).getByRole("button", { name: "API key" }));
    const key = within(form).getByLabelText(/API key/) as HTMLInputElement;
    expect(key.type).toBe("password");
    fireEvent.change(key, { target: { value: "sk-secret" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(api.createCustomServer).toHaveBeenCalledWith("u1", {
        name: "llm.example.com",
        baseUrl: "https://llm.example.com/v1",
        apiKey: "sk-secret",
      }),
    );
    expect(key.value).toBe("");
  });

  it("shows what the server said when it refused the key", async () => {
    api.createCustomServer.mockRejectedValue(
      new ApiError("rejected", {
        status: 422,
        detailObject: { code: "provider_key_rejected", message: "Rejected.", providerMessage: "Invalid API key provided" },
      }),
    );
    renderTab([]);
    fireEvent.click(await screen.findByRole("button", { name: "Add a custom server" }));
    const form = await screen.findByRole("form", { name: "Add a custom server" });
    fireEvent.change(within(form).getByLabelText("Base URL"), { target: { value: "https://gw.example.com/v1" } });
    fireEvent.click(within(form).getByRole("button", { name: "Name" }));
    fireEvent.change(within(form).getByLabelText(/Name/), { target: { value: "Gateway" } });
    fireEvent.click(within(form).getByRole("button", { name: "API key" }));
    fireEvent.change(within(form).getByLabelText(/API key/), { target: { value: "bad" } });
    fireEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText(/The server rejected this key/)).toBeInTheDocument();
    expect(within(form).getByText("Gateway says: “Invalid API key provided”")).toBeInTheDocument();
  });

  it("edits only what changed", async () => {
    api.updateCustomServer.mockResolvedValue(server({ name: "Lab vLLM" }));
    renderTab([server()]);
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Edit" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Edit Team vLLM");
    expect(within(dialog).queryByLabelText(/API key/)).toBeNull();
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Lab vLLM" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.updateCustomServer).toHaveBeenCalledWith("u1", SERVER_ID, { name: "Lab vLLM" }));
  });

  it("removes a server only after the confirmation", async () => {
    api.removeCustomServer.mockResolvedValue(undefined);
    // Inside the fresh-sign-in window (a hint is shown): the write goes at once.
    renderTab([{ ...OPENAI, keyHint: "abcd" }, server({ keyHint: "wxyz" })]);
    const menu = await openMenu();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove" }));
    expect(api.removeCustomServer).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Remove Team vLLM?");
    api.getProviders.mockResolvedValue([OPENAI]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.removeCustomServer).toHaveBeenCalledWith("u1", SERVER_ID));
    await waitFor(() => expect(row()).toBeNull());
    expect(api.removeProvider).not.toHaveBeenCalled();
  });
});

describe("the picker", () => {
  it("groups a custom server's models under the server's name", async () => {
    const groups: ProviderModelGroup[] = [
      {
        id: PROVIDER_ID,
        name: "Team vLLM",
        models: [
          {
            spec: `${PROVIDER_ID}:qwen3-coder`,
            name: "qwen3-coder",
            contextWindow: 128000,
            maxOutput: null,
            reasoning: false,
            effortLevels: [],
            defaultEffort: null,
            inputs: ["text"],
            releaseDate: null,
            default: false,
          },
        ],
      },
    ];
    const onChange = vi.fn();
    render(
      <QueryClientProvider client={client()}>
        <TooltipProvider>
          <ModelPicker aria-label="Model" value="" groups={groups} providers={[server()]} onChange={onChange} />
        </TooltipProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
    const list = await screen.findByRole("listbox");
    expect(within(list).getByText("Team vLLM")).toBeInTheDocument();
    expect(within(list).queryByText(PROVIDER_ID)).toBeNull();
    fireEvent.click(within(list).getByText("qwen3-coder"));
    expect(onChange).toHaveBeenCalledWith(`${PROVIDER_ID}:qwen3-coder`);
  });
});
