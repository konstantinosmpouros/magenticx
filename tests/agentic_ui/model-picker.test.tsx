// @vitest-environment happy-dom
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The picker rule (plan 47 §3.3–3.5): wherever a model is chosen, only the
 * models of the user's active providers, grouped by provider, each with its
 * context window and reasoning; an empty state that links to Settings →
 * Providers; a saved choice whose provider is off keeps showing, with
 * "Needs OpenAI · off". The agent page's per-slot choice ("Use one model for
 * all", "Back to default", "Choose a model to use this agent"), a draft's
 * Try it check, and the composer's effort levels from the main model.
 */

const api = vi.hoisted(() => ({
  getProviders: vi.fn(),
  getProviderModels: vi.fn(),
  getAgentModelChoice: vi.fn(),
  setAgentModelChoice: vi.fn(),
}));
vi.mock("@/shared/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/shared/lib/api")>()),
  ...api,
}));

import { ModelPicker } from "@/shared/ui/model-picker";
import { AgentModelSection } from "@/features/agents/components/detail/AgentModelSection";
import { useAgentModelSlots } from "@/features/agents/hooks/useAgentModelSlots";
import { draftProviderBlock } from "@/features/agents/lib/modelAvailability";
import { useAgentEffort } from "@/features/chat/hooks/useAgentEffort";
import { agentModelStatus, formatContextWindow, providerOfSpec, specStatus } from "@/shared/lib/providers";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type {
  AgentModelChoice,
  AgentModelSlot,
  Provider,
  ProviderModel,
  ProviderModelGroup,
  ProviderState,
} from "@/shared/lib/types";

const model = (spec: string, name: string, extra: Partial<ProviderModel> = {}): ProviderModel => ({
  spec,
  name,
  contextWindow: 200000,
  maxOutput: null,
  reasoning: false,
  effortLevels: [],
  defaultEffort: null,
  inputs: ["text"],
  releaseDate: null,
  ...extra,
});

const GROUPS: ProviderModelGroup[] = [
  {
    id: "anthropic",
    name: "Anthropic",
    models: [
      model("anthropic:claude-opus-5", "Claude Opus 5", {
        reasoning: true,
        effortLevels: ["low", "medium", "high", "max"],
        defaultEffort: "high",
      }),
      model("anthropic:claude-haiku-5", "Claude Haiku 5"),
    ],
  },
  { id: "google", name: "Google", models: [model("google:gemini-3-pro", "Gemini 3 Pro", { contextWindow: 1_000_000 })] },
];

const provider = (id: string, name: string, state: ProviderState): Provider => ({
  id,
  name,
  kind: "builtin",
  needsKey: true,
  state,
  brokenReason: null,
  validatedAt: null,
  lastCheckedAt: null,
  modelCount: 1,
  keyHint: null,
  createdAt: null,
});

const PROVIDERS: Provider[] = [
  provider("openai", "OpenAI", "inactive"),
  provider("anthropic", "Anthropic", "active"),
  provider("google", "Google", "active"),
  provider("xai", "xAI", "broken"),
];

const slot = (extra: Partial<AgentModelSlot>): AgentModelSlot => ({
  slot: "main",
  label: "Main agent",
  defaultSpec: "openai:gpt-6-luna",
  spec: null,
  effectiveSpec: "openai:gpt-6-luna",
  provider: "openai",
  available: false,
  reason: "provider_inactive",
  ...extra,
});

beforeAll(() => {
  // cmdk scrolls the active item into view and measures its list.
  Element.prototype.scrollIntoView = vi.fn();
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});

beforeEach(() => {
  vi.clearAllMocks();
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
const wrap = (ui: ReactNode) => (
  <QueryClientProvider client={client()}>
    <TooltipProvider>{ui}</TooltipProvider>
  </QueryClientProvider>
);

describe("ModelPicker", () => {
  it("lists only the active providers' models, grouped, with context window and reasoning", async () => {
    const onChange = vi.fn();
    render(wrap(<ModelPicker aria-label="Model" value="" groups={GROUPS} providers={PROVIDERS} onChange={onChange} />));
    fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
    const list = await screen.findByRole("listbox");
    expect(within(list).getByText("Anthropic")).toBeInTheDocument();
    expect(within(list).getByText("Google")).toBeInTheDocument();
    expect(within(list).queryByText("OpenAI")).toBeNull();
    // Compact rows: the context shortened, reasoning as a labelled mark.
    expect(within(list).getAllByText("200K").length).toBeGreaterThan(0);
    expect(within(list).getAllByLabelText("Reasoning").length).toBeGreaterThan(0);
    expect(within(list).getByText("1M")).toBeInTheDocument();
    fireEvent.click(within(list).getByText("Gemini 3 Pro"));
    expect(onChange).toHaveBeenCalledWith("google:gemini-3-pro");
  });

  it("narrows the list to one provider from the filter in the search bar", async () => {
    render(wrap(<ModelPicker aria-label="Model" value="" groups={GROUPS} providers={PROVIDERS} onChange={vi.fn()} />));
    fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
    const list = await screen.findByRole("listbox");
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter by provider" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Google/ }));
    expect(within(list).queryByText("Anthropic")).toBeNull();
    expect(within(list).getByText("Gemini 3 Pro")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Filter: Google" })).toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("button", { name: "Filter: Google" }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /All providers/ }));
    expect(within(list).getByText("Anthropic")).toBeInTheDocument();
  });

  it("says to turn on a provider when none is on, linking to Providers", async () => {
    render(wrap(<ModelPicker aria-label="Model" value="" groups={[]} providers={PROVIDERS} onChange={vi.fn()} />));
    fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
    expect(await screen.findByText("Turn on a provider to choose a model")).toBeInTheDocument();
    const opened = vi.fn();
    window.addEventListener("mx:open-settings", opened);
    fireEvent.click(screen.getByRole("button", { name: "Open Providers" }));
    window.removeEventListener("mx:open-settings", opened);
    expect((opened.mock.calls[0][0] as CustomEvent).detail).toEqual({ tab: "providers" });
  });

  it("keeps a saved model whose provider is off, with the chip that says why", () => {
    const { rerender } = render(
      wrap(<ModelPicker aria-label="Model" value="openai:gpt-6-luna" groups={GROUPS} providers={PROVIDERS} onChange={vi.fn()} />),
    );
    const trigger = screen.getByRole("combobox", { name: "Model" });
    expect(trigger).toHaveTextContent("gpt-6-luna");
    expect(trigger).toHaveTextContent("Needs OpenAI · off");
    expect(trigger).toHaveAttribute("aria-invalid", "true");
    rerender(
      wrap(<ModelPicker aria-label="Model" value="xai:grok-5" groups={GROUPS} providers={PROVIDERS} onChange={vi.fn()} />),
    );
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveTextContent("Needs xAI · key rejected");
  });

  it("offers Same as above for a sub-agent", async () => {
    const onChange = vi.fn();
    render(
      wrap(
        <ModelPicker aria-label="Model" value="anthropic:claude-haiku-5" inheritLabel="Claude Opus 5" groups={GROUPS} onChange={onChange} />,
      ),
    );
    fireEvent.click(screen.getByRole("combobox", { name: "Model" }));
    fireEvent.click(await screen.findByText("Same as above"));
    expect(onChange).toHaveBeenCalledWith("");
  });
});

describe("the rule's helpers", () => {
  it("reads providers from specs, endpoints included", () => {
    expect(providerOfSpec("openai:gpt-6")).toBe("openai");
    expect(providerOfSpec("endpoint:vllm:qwen3-coder")).toBe("endpoint:vllm");
    expect(formatContextWindow(400000)).toBe("400K context");
    expect(formatContextWindow(null)).toBeNull();
  });

  it("tells off, rejected and no-longer-listed apart", () => {
    expect(specStatus("anthropic:claude-opus-5", GROUPS, PROVIDERS)).toBeNull();
    expect(specStatus("openai:gpt-6-luna", GROUPS, PROVIDERS)?.label).toBe("Needs OpenAI · off");
    expect(specStatus("xai:grok-5", GROUPS, PROVIDERS)?.label).toBe("Needs xAI · key rejected");
    expect(specStatus("anthropic:claude-2", GROUPS, PROVIDERS)?.label).toBe("Model unavailable");
  });

  it("asks a platform agent on an off default to choose; names the provider for your own", () => {
    const choice: AgentModelChoice = { runnable: false, slots: [slot({})] };
    expect(agentModelStatus(choice, PROVIDERS, { platform: true })?.label).toBe("Choose a model to use this agent");
    expect(agentModelStatus(choice, PROVIDERS, { platform: false })?.label).toBe("Needs OpenAI · off");
    const fine: AgentModelChoice = { runnable: true, slots: [slot({ available: true, reason: null })] };
    expect(agentModelStatus(fine, PROVIDERS, { platform: true })).toBeNull();
  });

  it("blocks a Try it draft whose sub-agent needs a provider that is off", () => {
    const draft = {
      model: "anthropic:claude-opus-5",
      subagents: [
        { uid: "a", name: "x", description: "", prompt: "", model: "", tools: [], subagents: [] },
        { uid: "b", name: "y", description: "", prompt: "", model: "openai:gpt-6-luna", tools: [], subagents: [] },
      ],
    };
    expect(draftProviderBlock(draft, GROUPS, PROVIDERS)).toEqual({
      code: "provider_inactive",
      providers: ["openai"],
      agentId: null,
    });
    expect(draftProviderBlock({ model: "anthropic:claude-opus-5", subagents: [] }, GROUPS, PROVIDERS)).toBeNull();
    // Lists not loaded yet: no block.
    expect(draftProviderBlock(draft, null, null)).toBeNull();
  });
});

function Section({ platform }: { platform: boolean }) {
  const slots = useAgentModelSlots("u1", "omni");
  return <AgentModelSection agentName="Omni" platform={platform} slots={slots} />;
}

describe("the agent page's Model section", () => {
  const blocked: AgentModelChoice = {
    runnable: false,
    slots: [
      slot({}),
      slot({ slot: "researcher", label: "researcher", defaultSpec: "openai:gpt-6-mini", effectiveSpec: "openai:gpt-6-mini" }),
    ],
  };

  beforeEach(() => {
    api.getProviders.mockResolvedValue(PROVIDERS);
    api.getProviderModels.mockResolvedValue(GROUPS);
    api.getAgentModelChoice.mockResolvedValue(blocked);
  });

  it("asks to choose a model when a platform agent's default provider is off", async () => {
    render(wrap(<Section platform />));
    expect(await screen.findByText("Choose a model to use this agent")).toBeInTheDocument();
    expect(screen.getAllByText("Needs OpenAI · off").length).toBe(2);
  });

  it("saves one slot, every slot, and back to default", async () => {
    const picked: AgentModelChoice = {
      runnable: true,
      slots: [
        slot({ spec: "anthropic:claude-opus-5", effectiveSpec: "anthropic:claude-opus-5", provider: "anthropic", available: true, reason: null }),
        slot({ slot: "researcher", label: "researcher", spec: "anthropic:claude-opus-5", effectiveSpec: "anthropic:claude-opus-5", provider: "anthropic", available: true, reason: null }),
      ],
    };
    api.setAgentModelChoice.mockResolvedValue(picked);
    render(wrap(<Section platform />));
    fireEvent.click(await screen.findByRole("combobox", { name: "Model for Main agent" }));
    fireEvent.click(await screen.findByText("Claude Haiku 5"));
    await waitFor(() =>
      expect(api.setAgentModelChoice).toHaveBeenCalledWith("u1", "omni", { slots: { main: "anthropic:claude-haiku-5" } }),
    );

    fireEvent.click(await screen.findByRole("combobox", { name: "Use one model for every slot" }));
    fireEvent.click(within(await screen.findByRole("listbox")).getByText("Claude Opus 5"));
    await waitFor(() =>
      expect(api.setAgentModelChoice).toHaveBeenLastCalledWith("u1", "omni", { all: "anthropic:claude-opus-5" }),
    );
    // The answer is what the section shows: runnable, both slots overridden.
    await waitFor(() => expect(screen.queryByText("Choose a model to use this agent")).toBeNull());
    const backs = screen.getAllByRole("button", { name: "Back to default" });
    expect(backs).toHaveLength(2);
    fireEvent.click(backs[1]);
    await waitFor(() =>
      expect(api.setAgentModelChoice).toHaveBeenLastCalledWith("u1", "omni", { slots: { researcher: null } }),
    );
    fireEvent.click(screen.getByRole("button", { name: "All back to default" }));
    await waitFor(() => expect(api.setAgentModelChoice).toHaveBeenLastCalledWith("u1", "omni", { all: null }));
  });
});

describe("the composer's effort levels", () => {
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client()}>{children}</QueryClientProvider>
  );

  it("come from the agent's main model, with its default", async () => {
    window.localStorage.clear();
    api.getProviderModels.mockResolvedValue(GROUPS);
    api.getAgentModelChoice.mockResolvedValue({
      runnable: true,
      slots: [slot({ spec: "anthropic:claude-opus-5", effectiveSpec: "anthropic:claude-opus-5", available: true, reason: null })],
    });
    const { result } = renderHook(() => useAgentEffort({ userId: "u1", agentId: "omni" }), { wrapper });
    await waitFor(() => expect(result.current.efforts).toEqual(["low", "medium", "high", "max"]));
    expect(result.current.effort).toBe("high");
    act(() => result.current.setEffort("max"));
    expect(result.current.choice).toEqual({ agentId: "omni", level: "max" });
  });

  it("hide when the main model has no known levels", async () => {
    api.getProviderModels.mockResolvedValue(GROUPS);
    api.getAgentModelChoice.mockResolvedValue({
      runnable: true,
      slots: [slot({ effectiveSpec: "anthropic:claude-haiku-5", available: true, reason: null })],
    });
    const { result } = renderHook(() => useAgentEffort({ userId: "u1", agentId: "trip" }), { wrapper });
    await waitFor(() => expect(api.getAgentModelChoice).toHaveBeenCalled());
    await waitFor(() => expect(api.getProviderModels).toHaveBeenCalled());
    expect(result.current.efforts).toEqual([]);
    expect(result.current.effort).toBeNull();
  });
});
