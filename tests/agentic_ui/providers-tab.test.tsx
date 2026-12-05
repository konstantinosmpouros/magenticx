// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings → Providers (plan 47 §3.2, §6): a row per provider with its
 * state chip and only the actions that state allows; a write-only key field
 * that is cleared the moment it is sent; a rejected key that stores nothing;
 * the fresh sign-in (step-up) on a key write; turning off at once; Remove
 * behind a confirmation; the broken banner; nothing else. Then the chat's
 * gating: a provider refusal becomes the banner's words, the composer's agent
 * is known to be blocked before sending, and voice needs OpenAI on.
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
import { resolveSettingsTab } from "@/features/settings/lib/settingsTabs";
import { providerFactsLine, providerRowActions } from "@/features/settings/lib/providerRows";
import { useComposerProviderGate } from "@/features/chat/hooks/useComposerProviderGate";
import { reportProviderBlock } from "@/features/inference/inferenceErrors";
import { ApiError } from "@/shared/lib/http";
import {
  describeProviderBlock,
  providerBlockFrom,
  providerStateChip,
  speechCapability,
} from "@/shared/lib/providers";
import { useProviderBlockStore } from "@/shared/stores/providerBlockStore";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { Provider, ProviderState } from "@/shared/lib/types";

const provider = (id: string, name: string, state: ProviderState, extra: Partial<Provider> = {}): Provider => ({
  id,
  name,
  kind: "builtin",
  needsKey: true,
  state,
  brokenReason: null,
  validatedAt: state === "not_configured" || state === "configured" ? null : "2026-12-03T10:00:00Z",
  lastCheckedAt: null,
  modelCount: state === "not_configured" || state === "configured" ? 0 : 42,
  keyHint: null,
  createdAt: null,
  ...extra,
});

const EVERY_STATE: Provider[] = [
  provider("openai", "OpenAI", "active"),
  provider("anthropic", "Anthropic", "validated"),
  provider("google", "Google", "not_configured"),
  provider("xai", "xAI", "configured"),
  provider("mistral", "Mistral", "inactive"),
  provider("endpoint:vllm", "Local vLLM", "broken", { kind: "endpoint", brokenReason: "provider_401" }),
];

const STEP_UP = new ApiError("Confirm it's you", {
  status: 403,
  detailObject: { code: "step_up_required", message: "Confirm it's you" },
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

function renderTab(list: Provider[] = EVERY_STATE) {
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

const row = (id: string) => document.querySelector(`[data-provider="${id}"]`) as HTMLElement;

/** A row's ⋯ menu, opened from the keyboard as Radix allows in happy-dom. */
async function openMenu(name: string) {
  fireEvent.keyDown(await screen.findByRole("button", { name: `More for ${name}` }), { key: "Enter" });
  return screen.findByRole("menu");
}

beforeEach(() => {
  vi.clearAllMocks();
  api.getProviderModels.mockResolvedValue([]);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("the state of each provider", () => {
  it("names every state with its chip", () => {
    expect(providerStateChip({ state: "not_configured", validatedAt: null }).label).toBe("Not set up");
    expect(providerStateChip({ state: "configured", validatedAt: null }).label).toBe("Saved, not tested");
    expect(providerStateChip({ state: "validated", validatedAt: "2026-12-03T10:00:00Z" }).label).toBe(
      "Validated 3 Dec",
    );
    expect(providerStateChip({ state: "active", validatedAt: null }).label).toBe("Active");
    expect(providerStateChip({ state: "inactive", validatedAt: null }).label).toBe("Off");
    expect(providerStateChip({ state: "broken", validatedAt: null }).label).toBe("Key rejected");
  });

  it("offers only the actions a state allows", () => {
    const ids = (state: ProviderState) => providerRowActions({ state, needsKey: true }).map((a) => a.id);
    expect(ids("not_configured")).toEqual([]);
    expect(ids("configured")).toEqual(["test", "replace", "remove"]);
    expect(ids("validated")).toEqual(["test", "replace", "remove"]);
    expect(ids("active")).toEqual(["test", "replace", "remove"]);
    expect(ids("inactive")).toEqual(["remove"]);
    expect(ids("broken")).toEqual(["remove"]);
  });

  it("shows the key's hint and dates only when the bridge sends them (the fresh-sign-in window)", () => {
    expect(providerFactsLine(provider("openai", "OpenAI", "active"))).toBe("42 models · tested 3 Dec");
    expect(
      providerFactsLine(
        provider("openai", "OpenAI", "active", { keyHint: "abcd", createdAt: "2026-12-01T09:00:00Z" }),
      ),
    ).toBe("42 models · tested 3 Dec · key ends in abcd · added 1 Dec");
  });

  it("renders a row per provider with its chip, switch or buttons", async () => {
    renderTab();
    await screen.findByText("OpenAI");
    expect(within(row("openai")).getByText("Active")).toBeInTheDocument();
    expect(within(row("openai")).getByRole("switch", { name: "Use OpenAI" })).toHaveAttribute("aria-checked", "true");
    expect(within(row("anthropic")).getByText("Validated 3 Dec")).toBeInTheDocument();
    expect(within(row("anthropic")).getByRole("switch")).toHaveAttribute("aria-checked", "false");
    expect(within(row("google")).getAllByRole("button", { name: /Set up/ }).length).toBeGreaterThan(0);
    expect(within(row("google")).queryByRole("switch")).toBeNull();
    // Not set up: nothing to test or remove, so no ⋯ menu.
    expect(within(row("google")).queryByRole("button", { name: "More for Google" })).toBeNull();
    expect(within(row("xai")).getByText("Saved, not tested")).toBeInTheDocument();
    expect(within(row("xai")).queryByRole("switch")).toBeNull();
    const xaiMenu = await openMenu("xAI");
    expect(within(xaiMenu).getByRole("menuitem", { name: "Test connection" })).toBeInTheDocument();
    expect(within(xaiMenu).getByRole("menuitem", { name: "Replace key" })).toBeInTheDocument();
    fireEvent.keyDown(xaiMenu, { key: "Escape" });
    expect(within(row("mistral")).getByText("Off")).toBeInTheDocument();
    const offMenu = await openMenu("Mistral");
    expect(within(offMenu).queryByRole("menuitem", { name: "Test connection" })).toBeNull();
    expect(within(offMenu).getByRole("menuitem", { name: "Remove" })).toBeInTheDocument();
    fireEvent.keyDown(offMenu, { key: "Escape" });
    expect(within(row("endpoint:vllm")).getByText("Key rejected")).toBeInTheDocument();
    // Every provider wears its mark; an endpoint a neutral server.
    expect(row("openai").querySelector('[data-provider-logo="openai"]')).not.toBeNull();
    expect(row("anthropic").querySelector('[data-provider-logo="anthropic"]')).not.toBeNull();
    expect(row("endpoint:vllm").querySelector('[data-provider-logo="endpoint"]')).not.toBeNull();
  });

  it("puts a destructive banner on top for a rejected key, whose Replace key opens the form", async () => {
    renderTab();
    const banner = await screen.findByText("Local vLLM rejected your key");
    const alert = banner.closest("[role=alert]") as HTMLElement;
    fireEvent.click(within(alert).getAllByRole("button", { name: /Replace key/ })[0]);
    expect(within(row("endpoint:vllm")).getByLabelText("New API key")).toHaveAttribute("type", "password");
  });
});

describe("saving a key", () => {
  it("sends the key once, clears the field at once, and closes the form when saved", async () => {
    let resolveSave: (value: Provider) => void = () => undefined;
    api.saveProviderKey.mockReturnValue(new Promise<Provider>((resolve) => (resolveSave = resolve)));
    renderTab([provider("google", "Google", "not_configured")]);
    // The row's button (a second one, for phones, sits under the facts).
    fireEvent.click((await screen.findAllByRole("button", { name: /Set up/ }))[0]);
    const field = screen.getByLabelText("API key") as HTMLInputElement;
    expect(field.type).toBe("password");
    expect(field).toHaveAttribute("autocomplete", "new-password");
    fireEvent.change(field, { target: { value: "  AIza-secret  " } });
    fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalledWith("u1", "google", "AIza-secret"));
    // Cleared before the answer: the key is never held while it travels.
    expect(field.value).toBe("");
    await act(async () => resolveSave(provider("google", "Google", "validated")));
    await waitFor(() => expect(screen.queryByLabelText("API key")).toBeNull());
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Google key saved" }));
  });

  it("says a rejected key was not saved, and keeps the form open and empty", async () => {
    api.saveProviderKey.mockRejectedValue(
      new ApiError("rejected", { status: 422, detailObject: { code: "provider_key_rejected" } }),
    );
    renderTab([provider("google", "Google", "not_configured")]);
    // The row's button (a second one, for phones, sits under the facts).
    fireEvent.click((await screen.findAllByRole("button", { name: /Set up/ }))[0]);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Google rejected this key. Nothing was saved");
    expect(screen.getByLabelText("API key")).toHaveValue("");
  });

  it("turns a key that passes on, and says so", async () => {
    api.saveProviderKey.mockResolvedValue(provider("google", "Google", "active"));
    renderTab([provider("google", "Google", "not_configured")]);
    fireEvent.click((await screen.findAllByRole("button", { name: /Set up/ }))[0]);
    api.getProviders.mockResolvedValue([provider("google", "Google", "active")]);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "AIza" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(
        expect.objectContaining({ title: "Google key saved", description: expect.stringMatching(/^Tested and turned on/) }),
      ),
    );
    await waitFor(() => expect(within(row("google")).getByText("Active")).toBeInTheDocument());
  });

  it("shows what the provider said when it refused the key", async () => {
    api.saveProviderKey.mockRejectedValue(
      new ApiError("rejected", {
        status: 422,
        detailObject: {
          code: "provider_key_rejected",
          message: "Google rejected this key.",
          providerMessage: "API key not valid. Please pass a valid API key.",
        },
      }),
    );
    renderTab([provider("google", "Google", "not_configured")]);
    fireEvent.click((await screen.findAllByRole("button", { name: /Set up/ }))[0]);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "wrong" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Google rejected this key. Nothing was saved");
    expect(alert).toHaveTextContent("Google says: “API key not valid. Please pass a valid API key.”");
  });

  it("asks Anthropic, and only Anthropic, for a workspace id, and sends it with the key", async () => {
    api.saveProviderKey.mockResolvedValue(provider("anthropic", "Anthropic", "active", { workspaceId: "wrkspc_01ab" }));
    renderTab([
      // Inside the fresh-sign-in window (a hint is shown): the save goes at once.
      provider("anthropic", "Anthropic", "broken", { workspaceId: "wrkspc_old", keyHint: "abcd" }),
      provider("google", "Google", "not_configured"),
    ]);
    fireEvent.click((await screen.findAllByRole("button", { name: /Set up/ }))[0]);
    expect(within(row("google")).queryByLabelText(/Workspace ID/)).toBeNull();
    fireEvent.click(within(row("google")).getByRole("button", { name: "Cancel" }));

    fireEvent.click(within(row("anthropic")).getAllByRole("button", { name: /Replace key/ })[0]);
    const workspace = within(row("anthropic")).getByLabelText(/Workspace ID/) as HTMLInputElement;
    expect(workspace.type).toBe("text");
    expect(workspace).toHaveValue("wrkspc_old");
    fireEvent.change(within(row("anthropic")).getByLabelText("New API key"), { target: { value: "sk-ant" } });

    fireEvent.change(workspace, { target: { value: "not valid!" } });
    fireEvent.click(within(row("anthropic")).getByRole("button", { name: "Save and test" }));
    expect(await within(row("anthropic")).findByText(/A workspace ID has only letters/)).toBeInTheDocument();
    expect(api.saveProviderKey).not.toHaveBeenCalled();

    fireEvent.change(workspace, { target: { value: "wrkspc_01ab" } });
    fireEvent.click(within(row("anthropic")).getByRole("button", { name: "Save and test" }));
    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalledWith("u1", "anthropic", "sk-ant", "wrkspc_01ab"));
  });

  it("sends an emptied workspace id as null (cleared)", async () => {
    api.saveProviderKey.mockResolvedValue(provider("anthropic", "Anthropic", "active"));
    renderTab([provider("anthropic", "Anthropic", "not_configured")]);
    fireEvent.click((await screen.findAllByRole("button", { name: /Set up/ }))[0]);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-ant" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalledWith("u1", "anthropic", "sk-ant", null));
  });

  it("shows a set workspace id in the facts line", () => {
    expect(
      providerFactsLine(provider("anthropic", "Anthropic", "active", { workspaceId: "wrkspc_01ab" })),
    ).toBe("42 models · tested 3 Dec · workspace wrkspc_01ab");
  });

  it("asks for the fresh Microsoft sign-in when the bridge wants it, then saves once more", async () => {
    const popup = { location: { href: "" }, closed: false, close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, "open").mockReturnValue(popup);
    api.saveProviderKey
      .mockRejectedValueOnce(STEP_UP)
      .mockResolvedValueOnce(provider("google", "Google", "validated"));
    renderTab([provider("google", "Google", "not_configured")]);
    // The row's button (a second one, for phones, sits under the facts).
    fireEvent.click((await screen.findAllByRole("button", { name: /Set up/ }))[0]);
    fireEvent.change(screen.getByLabelText("API key"), { target: { value: "k" } });
    fireEvent.click(screen.getByRole("button", { name: "Save and test" }));
    await waitFor(() => expect(open).toHaveBeenCalled());
    expect(await screen.findByText(/Confirm it's you in the Microsoft window/)).toBeInTheDocument();
    act(() => {
      window.dispatchEvent(
        new MessageEvent("message", { data: { type: "magenticx:step-up", ok: true }, origin: window.location.origin }),
      );
    });
    await waitFor(() => expect(api.saveProviderKey).toHaveBeenCalledTimes(2));
    expect(api.saveProviderKey.mock.calls[1]).toEqual(["u1", "google", "k"]);
  });
});

describe("on, off, test and remove", () => {
  it("turns a provider off at once, without a sign-in", async () => {
    let answer: (value: Provider) => void = () => undefined;
    api.setProviderEnabled.mockReturnValue(new Promise<Provider>((resolve) => (answer = resolve)));
    renderTab([provider("openai", "OpenAI", "active")]);
    fireEvent.click(await screen.findByRole("switch", { name: "Use OpenAI" }));
    // Optimistic: the chip says Off before the bridge answers.
    await waitFor(() => expect(within(row("openai")).getByText("Off")).toBeInTheDocument());
    // What the bridge knows from now on (the refetch after the write).
    api.getProviders.mockResolvedValue([provider("openai", "OpenAI", "inactive")]);
    await act(async () => answer(provider("openai", "OpenAI", "inactive")));
    await waitFor(() => expect(api.setProviderEnabled).toHaveBeenCalledWith("u1", "openai", false));
    expect(api.secretsStepUpUrl).not.toHaveBeenCalled();
  });

  it("rolls the switch back with a toast when turning on is refused", async () => {
    api.setProviderEnabled.mockRejectedValue(new ApiError("Test the key first", { status: 409 }));
    renderTab([provider("anthropic", "Anthropic", "validated")]);
    fireEvent.click(await screen.findByRole("switch", { name: "Use Anthropic" }));
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not turn Anthropic on" })),
    );
    expect(within(row("anthropic")).getByText("Validated 3 Dec")).toBeInTheDocument();
  });

  it("tests a saved key again and shows its new state", async () => {
    api.testProvider.mockResolvedValue(provider("xai", "xAI", "validated"));
    renderTab([provider("xai", "xAI", "configured")]);
    const menu = await openMenu("xAI");
    api.getProviders.mockResolvedValue([provider("xai", "xAI", "validated")]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Test connection" }));
    await waitFor(() => expect(within(row("xai")).getByText("Validated 3 Dec")).toBeInTheDocument());
  });

  it("removes only after the confirmation", async () => {
    api.removeProvider.mockResolvedValue(undefined);
    renderTab([provider("openai", "OpenAI", "active", { keyHint: "abcd" })]);
    const menu = await openMenu("OpenAI");
    api.getProviders.mockResolvedValue([provider("openai", "OpenAI", "not_configured")]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "Remove" }));
    expect(api.removeProvider).not.toHaveBeenCalled();
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Remove OpenAI?");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.removeProvider).toHaveBeenCalledWith("u1", "openai"));
    await waitFor(() => expect(within(row("openai")).getByText("Not set up")).toBeInTheDocument());
  });

  it("holds only the providers and custom servers: no embedding model, no MCP keys card", async () => {
    renderTab([provider("openai", "OpenAI", "active")]);
    expect(await screen.findByText("Custom servers")).toBeInTheDocument();
    expect(screen.queryByText("Embedding model")).toBeNull();
    expect(screen.queryByText("MCP server keys")).toBeNull();
    expect(screen.queryByRole("button", { name: /Open Plugins/ })).toBeNull();
  });
});

describe("the chat's gating", () => {
  it("reads a provider refusal (409 / 428) and words it", () => {
    const off = providerBlockFrom(
      new ApiError("x", {
        status: 409,
        detailObject: { code: "provider_inactive", providers: ["openai"], agentId: "omni" },
      }),
    );
    expect(off).toEqual({ code: "provider_inactive", providers: ["openai"], agentId: "omni" });
    expect(describeProviderBlock(off!, [{ id: "openai", name: "OpenAI" }]).title).toBe(
      "OpenAI is off. Turn it on or pick another model.",
    );
    const missing = providerBlockFrom(
      new ApiError("x", { status: 428, detailObject: { code: "provider_key_missing" } }),
    );
    expect(describeProviderBlock(missing!, []).title).toBe("No model provider is on");
    // Any other error keeps its usual toast.
    expect(providerBlockFrom(new ApiError("x", { status: 409, detailObject: { code: "run_active" } }))).toBeNull();
    expect(providerBlockFrom(new Error("network"))).toBeNull();
  });

  it("needs OpenAI on for voice, dictation and read-aloud, and says why", () => {
    expect(speechCapability([provider("openai", "OpenAI", "active")])).toEqual({ available: true, reason: null });
    expect(speechCapability([provider("openai", "OpenAI", "inactive")]).reason).toBe(
      "Needs OpenAI turned on in Settings → Providers",
    );
    expect(speechCapability([provider("openai", "OpenAI", "broken")]).available).toBe(false);
    // Still loading: never greyed out on a page load.
    expect(speechCapability(null).available).toBe(true);
  });

  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client()}>{children}</QueryClientProvider>
  );

  it("blocks the composer before sending when the agent's provider is off", async () => {
    api.getProviders.mockResolvedValue([provider("openai", "OpenAI", "inactive")]);
    api.getAgentModelChoice.mockResolvedValue({
      runnable: false,
      slots: [
        {
          slot: "main",
          label: "Main agent",
          defaultSpec: "openai:gpt-6-luna",
          spec: null,
          effectiveSpec: "openai:gpt-6-luna",
          provider: "openai",
          available: false,
          reason: "provider_inactive",
        },
      ],
    });
    const { result } = renderHook(() => useComposerProviderGate("u1", "omni"), { wrapper });
    await waitFor(() =>
      expect(result.current.block?.title).toBe("OpenAI is off. Turn it on or pick another model."),
    );
    expect(result.current.speech.available).toBe(false);
  });

  it("shows a refusal the bridge sent anyway as the banner, not a toast", async () => {
    api.getProviders.mockResolvedValue([provider("openai", "OpenAI", "active")]);
    api.getAgentModelChoice.mockReturnValue(new Promise(() => undefined));
    const { result } = renderHook(() => useComposerProviderGate("u1", "omni"), { wrapper });
    expect(result.current.block).toBeNull();
    const handled = reportProviderBlock(
      new ApiError("x", {
        status: 409,
        detailObject: { code: "provider_key_invalid", providers: ["openai"], agentId: "omni" },
      }),
    );
    expect(handled).toBe(true);
    await waitFor(() => expect(result.current.block?.title).toBe("OpenAI rejected your key"));
    act(() => useProviderBlockStore.getState().clear());
    expect(reportProviderBlock(new Error("boom"))).toBe(false);
  });
});

describe("the Providers section", () => {
  it("opens from its id and from the old Keys & providers links", () => {
    expect(resolveSettingsTab("providers")).toBe("providers");
    expect(resolveSettingsTab("keys-providers")).toBe("providers");
    expect(resolveSettingsTab("keys")).toBe("providers");
  });
});
