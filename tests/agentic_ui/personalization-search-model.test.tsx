// @vitest-environment happy-dom
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Settings → Personalization → Memory's search model (plan 47 phase 4): the
 * "Search model" row in place of the old "Manage memories" row, its status
 * line in every state, "Reference chat history" that can be switched on only
 * with a search model (and says it is paused rather than flipping the user's
 * preference), and a change of model only after the re-index confirmation.
 */

const { api, toast } = vi.hoisted(() => ({
  api: {
    getProviders: vi.fn(),
    getEmbeddingModel: vi.fn(),
    setEmbeddingModel: vi.fn(),
  },
  toast: vi.fn(),
}));
vi.mock("@/shared/lib/api", () => api);
vi.mock("@/shared/hooks/use-toast", () => ({
  toast,
  useToast: () => ({ toast, dismiss: vi.fn() }),
}));

import PersonalizationTab from "@/features/settings/components/profile_parts/PersonalizationTab";
import { historyPausedLine, historySwitchBlock, searchModelLine } from "@/features/settings/lib/searchModel";
import { TooltipProvider } from "@/shared/ui/tooltip";
import type { EmbeddingModelChoice, Provider, ProviderState, UserPreferences } from "@/shared/lib/types";

const provider = (id: string, name: string, state: ProviderState): Provider => ({
  id,
  name,
  kind: "builtin",
  needsKey: true,
  state,
  brokenReason: null,
  validatedAt: null,
  lastCheckedAt: null,
  modelCount: 3,
  keyHint: null,
  createdAt: null,
});

const SMALL = "openai:text-embedding-3-small";
const LARGE = "openai:text-embedding-3-large";
const GEMINI = "google:gemini-embedding-001";

const OPTIONS: EmbeddingModelChoice["providers"] = [
  {
    id: "openai",
    name: "OpenAI",
    models: [
      { spec: LARGE, name: "text-embedding-3-large", dimensions: 3072, releaseDate: "2024-01-26" },
      { spec: SMALL, name: "text-embedding-3-small", dimensions: 1536, releaseDate: "2024-01-25" },
    ],
  },
  {
    id: "google",
    name: "Google",
    models: [{ spec: GEMINI, name: "gemini-embedding-001", dimensions: 3072, releaseDate: "2025-07-14" }],
  },
];

const choice = (extra: Partial<EmbeddingModelChoice> = {}): EmbeddingModelChoice => ({
  spec: SMALL,
  provider: "openai",
  state: "ready",
  pendingMessages: 0,
  providers: OPTIONS,
  ...extra,
});

const NONE = choice({ spec: null, provider: null, state: "unset", providers: [] });

function renderTab({
  embedding = choice(),
  providers = [provider("openai", "OpenAI", "active"), provider("google", "Google", "active")],
  searchPastConvs = false,
  onOpenProviders = vi.fn(),
  onToggleSearchPastConvs = vi.fn(),
}: {
  embedding?: EmbeddingModelChoice;
  providers?: Provider[];
  searchPastConvs?: boolean;
  onOpenProviders?: () => void;
  onToggleSearchPastConvs?: () => void;
} = {}) {
  api.getEmbeddingModel.mockResolvedValue(embedding);
  api.getProviders.mockResolvedValue(providers);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <TooltipProvider>
        <PersonalizationTab
          userPreferences={{ searchPastConvs } as UserPreferences}
          userId="u1"
          onOpenProviders={onOpenProviders}
          onToggleSearchPastConvs={onToggleSearchPastConvs}
        />
      </TooltipProvider>
    </QueryClientProvider>,
  );
}

const historySwitch = () => screen.getByRole("switch", { name: "Reference chat history" });

beforeEach(() => {
  vi.clearAllMocks();
});

describe("the Memory card", () => {
  it("has no Manage memories row any more, and a Search model row in its place", async () => {
    renderTab();
    expect(await screen.findByText("Search model")).toBeInTheDocument();
    expect(screen.queryByText("Manage memories")).toBeNull();
    expect(screen.queryByText(/Agents → an agent → Memory/)).toBeNull();
    // The picker shows the (automatically) chosen model.
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Search model" })).toHaveTextContent("text-embedding-3-small"),
    );
  });

  it("shows no line once every message is indexed, and counts the ones still waiting", async () => {
    renderTab();
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Search model" })).toHaveTextContent("text-embedding-3-small"),
    );
    expect(document.querySelector("[data-search-line]")).toBeNull();

    renderTab({ embedding: choice({ pendingMessages: 1234 }) });
    expect(await screen.findByText("Indexing 1,234 messages…")).toBeInTheDocument();
  });

  it("says search is paused while the model's provider is off, with the link to Providers", async () => {
    const open = vi.fn();
    renderTab({
      embedding: choice({ state: "provider_inactive", providers: OPTIONS.slice(1) }),
      providers: [provider("openai", "OpenAI", "inactive"), provider("google", "Google", "active")],
      onOpenProviders: open,
    });
    const line = await screen.findByText(/OpenAI is off — turn it on in/);
    fireEvent.click(within(line).getByRole("button", { name: "Settings → Providers" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("with no provider that can embed: nothing to pick, and the way to get one", async () => {
    renderTab({ embedding: NONE, providers: [provider("anthropic", "Anthropic", "active")] });
    expect(await screen.findByText(/Turn on OpenAI or Google in/)).toBeInTheDocument();
    const picker = screen.getByRole("combobox", { name: "Search model" });
    expect(picker).toBeDisabled();
    expect(picker).toHaveTextContent("None available");
  });

  it("asks before re-indexing with another model, and changes it only on confirm", async () => {
    api.setEmbeddingModel.mockResolvedValue(choice({ spec: GEMINI, provider: "google", pendingMessages: 40 }));
    renderTab();
    const picker = await screen.findByRole("combobox", { name: "Search model" });
    await waitFor(() => expect(picker).toHaveTextContent("text-embedding-3-small"));
    fireEvent.click(picker);
    const option = await screen.findByRole("option", { name: /gemini-embedding-001/ });
    expect(within(option).getByText("3,072 dimensions")).toBeInTheDocument();
    fireEvent.click(option);

    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText("Re-index your messages with gemini-embedding-001?")).toBeInTheDocument();
    expect(within(dialog).getByText(/on your Google key, in the background/)).toBeInTheDocument();
    expect(api.setEmbeddingModel).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "Re-index" }));
    await waitFor(() => expect(api.setEmbeddingModel).toHaveBeenCalledWith("u1", GEMINI));
    expect(await screen.findByText("Indexing 40 messages…")).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("changes nothing when the confirmation is cancelled", async () => {
    renderTab();
    const picker = await screen.findByRole("combobox", { name: "Search model" });
    await waitFor(() => expect(picker).toHaveTextContent("text-embedding-3-small"));
    fireEvent.click(picker);
    fireEvent.click(await screen.findByRole("option", { name: /text-embedding-3-large/ }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(api.setEmbeddingModel).not.toHaveBeenCalled();
  });
});

describe("Reference chat history", () => {
  it("cannot be switched on without a search model, and says why (still focusable)", async () => {
    const toggle = vi.fn();
    const open = vi.fn();
    renderTab({ embedding: NONE, providers: [], onToggleSearchPastConvs: toggle, onOpenProviders: open });
    await screen.findByText(/Needs a search model: turn on OpenAI or Google in/);
    const control = historySwitch();
    expect(control).toHaveAttribute("aria-disabled", "true");
    expect(control).not.toBeDisabled(); // focusable, so the reason can be reached
    expect(control.getAttribute("aria-describedby")).toBeTruthy();
    fireEvent.click(control);
    expect(toggle).not.toHaveBeenCalled();
  });

  it("can be switched on once a search model is set", async () => {
    const toggle = vi.fn();
    renderTab({ onToggleSearchPastConvs: toggle });
    await waitFor(() =>
      expect(screen.getByRole("combobox", { name: "Search model" })).toHaveTextContent("text-embedding-3-small"),
    );
    expect(historySwitch()).toHaveAttribute("aria-disabled", "false");
    fireEvent.click(historySwitch());
    expect(toggle).toHaveBeenCalledTimes(1);
  });

  it("already on when the model goes away: stays on, says it is paused, can still be turned off", async () => {
    const toggle = vi.fn();
    renderTab({
      embedding: choice({ state: "provider_inactive", providers: [] }),
      providers: [provider("openai", "OpenAI", "inactive")],
      searchPastConvs: true,
      onToggleSearchPastConvs: toggle,
    });
    expect(await screen.findByText(/Paused\. OpenAI is off — turn it on in/)).toBeInTheDocument();
    expect(historySwitch()).toHaveAttribute("aria-checked", "true");
    fireEvent.click(historySwitch());
    expect(toggle).toHaveBeenCalledTimes(1);
  });
});

describe("the search model's words", () => {
  const names = [{ id: "openai", name: "OpenAI" }];

  it("covers every state", () => {
    expect(searchModelLine(choice(), names)).toBeNull();
    expect(searchModelLine(choice({ pendingMessages: 1 }), names)?.lead).toBe("Indexing 1 message…");
    expect(searchModelLine(choice({ state: "provider_broken" }), names)?.lead).toBe(
      "OpenAI rejected your key — replace it in ",
    );
    expect(searchModelLine(choice({ state: "model_unavailable" }), names)?.kind).toBe("paused");
    expect(searchModelLine(NONE, names)?.kind).toBe("none");
    expect(searchModelLine({ ...NONE, providers: OPTIONS }, names)?.kind).toBe("choose");
  });

  it("blocks switching on only while off and without a model", () => {
    expect(historySwitchBlock(NONE, false)?.link).toBe(true);
    expect(historySwitchBlock({ ...NONE, providers: OPTIONS }, false)?.lead).toBe(
      "Needs a search model: choose one below.",
    );
    expect(historySwitchBlock(NONE, true)).toBeNull();
    expect(historySwitchBlock(choice(), false)).toBeNull();
    expect(historySwitchBlock(null, false)).toBeNull();
    expect(historyPausedLine(choice(), true, names)).toBeNull();
    expect(historyPausedLine(NONE, true, names)?.kind).toBe("paused");
  });
});

// Act-flush for happy-dom: React Query settles its last render after the test.
afterEach(async () => {
  await act(async () => {});
});
