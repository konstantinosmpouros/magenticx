/**
 * Pure helpers for LLM providers (plan 47): the words a provider's state is
 * shown with, the reading of a "provider is not usable" refusal and the block
 * a composer or Try it shows before sending, the chips a model slot or an
 * agent wears when its provider is off, and which of the OpenAI-only
 * capabilities (voice, dictation, read-aloud) can run.
 *
 * Shared because Settings, the agents pages, the workflow builder and the
 * chat all show the same states in the same words.
 */
import { ApiError } from "./http";
import { i18n } from "./i18n";
import { formatDate } from "./i18n/format";
import { joinWithAnd } from "./i18nRecord";
import { ProviderBlockDetailSchema } from "./schemas";
import type {
  AgentModelChoice,
  AgentModelSlot,
  ModelPickerGroup,
  ModelSlotStatus,
  Provider,
  ProviderBlock,
  ProviderBlockCopy,
  ProviderCapability,
  ProviderStateChip,
} from "./types";

/** The provider that serves voice, dictation and read-aloud today (plan 47 §3.6). */
const SPEECH_PROVIDER_ID = "openai";

/** "3 Dec": a short date for a state line, or null when the value is not a date. */
export function shortDate(iso: string | null): string | null {
  if (!iso) return null;
  const time = Date.parse(iso);
  return Number.isFinite(time) ? formatDate(time, { day: "numeric", month: "short" }) : null;
}

/**
 * The state chip of a Settings row. "Validated" carries the date its test
 * passed, so the user can tell a fresh test from an old one.
 */
export function providerStateChip(provider: Pick<Provider, "state" | "validatedAt">): ProviderStateChip {
  switch (provider.state) {
    case "configured":
      return { state: provider.state, label: i18n.t("common:lib.providers.chip.savedNotTested"), tone: "neutral" };
    case "validated": {
      const date = shortDate(provider.validatedAt);
      return {
        state: provider.state,
        label: date
          ? i18n.t("common:lib.providers.chip.validatedOn", { date })
          : i18n.t("common:lib.providers.chip.validated"),
        tone: "neutral",
      };
    }
    case "active":
      return { state: provider.state, label: i18n.t("common:lib.providers.chip.active"), tone: "positive" };
    case "inactive":
      return { state: provider.state, label: i18n.t("common:lib.providers.chip.off"), tone: "muted" };
    case "broken":
      return { state: provider.state, label: i18n.t("common:lib.providers.chip.keyRejected"), tone: "destructive" };
    default:
      return { state: "not_configured", label: i18n.t("common:lib.providers.chip.notSetUp"), tone: "muted" };
  }
}

/**
 * A provider's display name from an id. The list's own name when it is known,
 * else a readable form of the id (`openai` → "OpenAI" is the list's job; an
 * unknown `endpoint:vllm` reads "vllm") so a chip never shows a raw spec.
 */
export function providerName(providers: ReadonlyArray<{ id: string; name: string }>, id: string): string {
  const known = providers.find((provider) => provider.id === id)?.name.trim();
  if (known) return known;
  // A user's own server is named by the user: its random id says nothing.
  if (isCustomProviderId(id)) return "Custom server";
  const bare = id.startsWith("endpoint:") ? id.slice("endpoint:".length) : id;
  return KNOWN_NAMES[bare] ?? bare;
}

// Only for a chip drawn before the provider list has loaded: the list's names win.
const KNOWN_NAMES: Record<string, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
};

/** The provider whose keys may need a workspace id (keys not scoped to a workspace). */
export const WORKSPACE_PROVIDER_ID = "anthropic";

/** What the bridge accepts as an Anthropic workspace id. */
export const WORKSPACE_ID_PATTERN = /^[A-Za-z0-9_-]{1,100}$/;

/** Whether a key write was refused because the provider rejected the key (`422 provider_key_rejected`). */
export function isProviderKeyRejected(error: unknown): error is ApiError {
  return error instanceof ApiError && error.status === 422 && error.detailObject?.code === "provider_key_rejected";
}

/**
 * The provider's own words from a refused key (`422 provider_key_rejected`'s
 * `providerMessage`, at most 300 characters), or null when it sent none.
 */
export function providerRejectionMessage(error: unknown): string | null {
  if (!isProviderKeyRejected(error)) return null;
  const text = error.detailObject?.providerMessage;
  return typeof text === "string" && text.trim() ? text.trim().slice(0, 300) : null;
}

/** The provider-id prefix of a server the user added themselves (plan 47 §3.12). */
const CUSTOM_PROVIDER_PREFIX = "endpoint:custom-";

/** Whether a provider id (or a spec) is one of the user's own custom servers. */
function isCustomProviderId(id: string): boolean {
  return id.startsWith(CUSTOM_PROVIDER_PREFIX);
}

/** A custom server's id on its own routes: `endpoint:custom-ab12…` → `custom-ab12…`. */
export function customServerId(providerId: string): string {
  return providerId.startsWith("endpoint:") ? providerId.slice("endpoint:".length) : providerId;
}

/** The provider part of a model spec: `openai:gpt-6` → `openai`, `endpoint:vllm:qwen` → `endpoint:vllm`. */
export function providerOfSpec(spec: string): string {
  const parts = spec.split(":");
  if (parts[0] === "endpoint" && parts.length >= 3) return `endpoint:${parts[1]}`;
  return parts[0] ?? "";
}

/** A model's picker entry by spec, with the group it is in, or null when no active provider lists it. */
export function findModel<G extends ModelPickerGroup>(
  groups: readonly G[],
  spec: string | null | undefined,
): { group: G; model: G["models"][number] } | null {
  if (!spec) return null;
  for (const group of groups) {
    const model = group.models.find((entry) => entry.spec === spec);
    if (model) return { group, model };
  }
  return null;
}

/**
 * The model a new agent, a template and a new LLM step start on: the one the
 * bridge marked (Claude when the user's Anthropic is on), else the first; ""
 * with no active provider.
 */
export function defaultModelSpec(groups: ReadonlyArray<{ models: ReadonlyArray<{ spec: string; default?: boolean }> }>): string {
  const models = groups.flatMap((group) => group.models);
  return (models.find((model) => model.default) ?? models[0])?.spec ?? "";
}

/** A model's readable name: the picker list's, else the spec without its provider. */
export function modelName(groups: readonly ModelPickerGroup[], spec: string | null | undefined): string {
  if (!spec) return "";
  const found = findModel(groups, spec);
  if (found) return found.model.name;
  const provider = providerOfSpec(spec);
  return provider && spec.startsWith(`${provider}:`) ? spec.slice(provider.length + 1) : spec;
}

/**
 * The name of the provider a model spec belongs to: its picker group's, else
 * the provider list's (a saved model whose provider is off is in no group).
 */
export function modelProviderName(
  groups: readonly ModelPickerGroup[],
  providers: ReadonlyArray<{ id: string; name: string }>,
  spec: string,
): string {
  return findModel(groups, spec)?.group.name || providerName(providers, providerOfSpec(spec));
}

/** "400K context", "1M context", "8,192 context": a context window as the picker shows it. */
export function formatContextWindow(tokens: number | null): string | null {
  if (!tokens) return null;
  if (tokens >= 1_000_000) {
    // One decimal at most, and none when it rounds away (1,047,576 → "1M").
    const millions = Math.round(tokens / 100_000) / 10;
    return `${millions}M context`;
  }
  if (tokens >= 10_000) return `${Math.round(tokens / 1000)}K context`;
  return `${tokens.toLocaleString("en-US")} context`;
}

/**
 * A refusal to start a run because of a provider (409 `provider_inactive` /
 * `provider_key_invalid`, 428 `provider_key_missing`), or null for any other
 * error — which keeps its usual toast.
 */
export function providerBlockFrom(error: unknown): ProviderBlock | null {
  if (!(error instanceof ApiError) || (error.status !== 409 && error.status !== 428)) return null;
  const parsed = ProviderBlockDetailSchema.safeParse(error.detailObject);
  if (!parsed.success) return null;
  return { code: parsed.data.code, providers: parsed.data.providers, agentId: parsed.data.agentId };
}

/** "OpenAI", "OpenAI and Anthropic", "OpenAI, Anthropic and Google". */
function joinNames(names: readonly string[]): string {
  return joinWithAnd(names, (rest, last) => i18n.t("common:lib.listAnd", { rest, last }));
}

/**
 * The banner's words for a blocked run (plan 47 §3.4): what is wrong, in the
 * provider's name, and what to do. Never a generic "failed to send". Every
 * provider it names rides along (`providers`) so the banner can show each
 * one's mark, and `action` is the short "what to do" a disabled Send, Try
 * again, Edit, dictation or voice control says on hover.
 */
export function describeProviderBlock(
  block: ProviderBlock,
  providers: ReadonlyArray<{ id: string; name: string }>,
): ProviderBlockCopy {
  const names = block.providers.map((id) => providerName(providers, id));
  if (block.code === "provider_key_missing" || names.length === 0) {
    return {
      providers: [],
      title: i18n.t("common:lib.providers.block.noneTitle"),
      description: i18n.t("common:lib.providers.block.noneDescription"),
      action: i18n.t("common:lib.providers.block.noneAction"),
    };
  }
  const who = joinNames(names);
  if (block.code === "provider_key_invalid") {
    return {
      providers: [...block.providers],
      title: i18n.t("common:lib.providers.block.keyInvalidTitle", { who }),
      description: i18n.t("common:lib.providers.block.keyInvalidDescription"),
      action: i18n.t("common:lib.providers.block.keyInvalidAction", { who }),
    };
  }
  return {
    providers: [...block.providers],
    title: i18n.t("common:lib.providers.block.offTitle", { who, count: names.length }),
    description: i18n.t("common:lib.providers.block.offDescription"),
    action: i18n.t("common:lib.providers.block.offAction", { who }),
  };
}

/**
 * The block a set of unusable models runs into, naming every provider that is
 * off (or whose key was rejected), or null when none is. A model its active
 * provider no longer lists is not a provider block: turning a provider on
 * would not help, so the model's own field says so instead.
 */
function providerBlockOf(
  unusable: ReadonlyArray<{ provider: string; reason: ModelSlotStatus["reason"] | null }>,
  agentId: string | null,
): ProviderBlock | null {
  const blocked = unusable.filter((entry) => entry.provider && entry.reason !== "model_unavailable");
  if (!blocked.length) return null;
  return {
    code: blocked.some((entry) => entry.reason === "provider_broken") ? "provider_key_invalid" : "provider_inactive",
    providers: [...new Set(blocked.map((entry) => entry.provider))],
    agentId,
  };
}

/** The provider a slot runs on: the bridge's word, else the provider part of its model. */
function slotProvider(slot: Pick<AgentModelSlot, "provider" | "effectiveSpec">): string {
  return slot.provider ?? (slot.effectiveSpec ? providerOfSpec(slot.effectiveSpec) : "");
}

/**
 * The block an agent's model choice implies before anything is sent (the
 * composer's banner), or null when it can run or is still loading.
 */
export function choiceProviderBlock(choice: AgentModelChoice | null | undefined, agentId: string): ProviderBlock | null {
  if (!choice || choice.runnable) return null;
  const unusable = choice.slots
    .filter((slot) => !slot.available)
    .map((slot) => ({ provider: slotProvider(slot), reason: slot.reason }));
  return providerBlockOf(unusable, agentId);
}

/**
 * The block a set of saved model specs runs into on this user's providers
 * (Try it's draft), judged from the picker list and the provider list.
 */
export function specsProviderBlock(
  specs: readonly string[],
  groups: readonly ModelPickerGroup[],
  providers: readonly Provider[],
): ProviderBlock | null {
  const unusable = specs.flatMap((spec) => {
    const status = specStatus(spec, groups, providers);
    return status ? [{ provider: providerOfSpec(spec), reason: status.reason }] : [];
  });
  return providerBlockOf(unusable, null);
}

/**
 * A slot's chip when its model cannot run: "Needs OpenAI · off", "Needs
 * OpenAI · key rejected", or "Model unavailable" when the provider no longer
 * lists it. Null when the slot is fine.
 */
export function slotStatus(
  slot: Pick<AgentModelSlot, "available" | "reason" | "provider" | "effectiveSpec">,
  providers: ReadonlyArray<{ id: string; name: string }>,
): ModelSlotStatus | null {
  if (slot.available) return null;
  const providerId = slotProvider(slot);
  const name = providerId ? providerName(providers, providerId) : i18n.t("common:lib.providers.slot.aProvider");
  if (slot.reason === "provider_broken") {
    return {
      reason: "provider_broken",
      label: i18n.t("common:lib.providers.slot.needsKeyRejected", { name }),
      provider: providerId || null,
    };
  }
  if (slot.reason === "model_unavailable") {
    return {
      reason: "model_unavailable",
      label: i18n.t("common:lib.providers.slot.modelUnavailable"),
      provider: providerId || null,
    };
  }
  return {
    reason: "provider_inactive",
    label: i18n.t("common:lib.providers.slot.needsOff", { name }),
    provider: providerId || null,
  };
}

/**
 * Why a saved model spec cannot run, judged from the picker list and the
 * provider list; null when an active provider offers it. A model the active
 * provider no longer lists is "unavailable"; otherwise the provider is off or
 * its key was rejected.
 */
export function specStatus(
  spec: string,
  groups: readonly ModelPickerGroup[],
  providers: readonly Provider[],
): ModelSlotStatus | null {
  if (findModel(groups, spec)) return null;
  const providerId = providerOfSpec(spec);
  const provider = providers.find((item) => item.id === providerId);
  const reason =
    provider?.state === "broken"
      ? "provider_broken"
      : provider?.state === "active"
        ? "model_unavailable"
        : "provider_inactive";
  return slotStatus(
    { available: false, reason, provider: providerId, effectiveSpec: spec },
    providers.length ? providers : groups,
  );
}

/**
 * The one chip an agent card or page header wears, or null when the agent can
 * run. A platform agent still on its default whose provider is off asks the
 * user to choose (plan 47 §3.5): no substitute is ever picked for them. Your
 * own agent names its models itself, so it says which provider it needs.
 */
export function agentModelStatus(
  choice: AgentModelChoice | null | undefined,
  providers: ReadonlyArray<{ id: string; name: string }>,
  { platform }: { platform: boolean },
): ModelSlotStatus | null {
  if (!choice) return null;
  const blocked = choice.slots.find((slot) => !slot.available);
  if (!blocked && choice.runnable) return null;
  const onDefault = !blocked || blocked.spec === null;
  if (platform && onDefault && blocked?.reason !== "provider_broken") {
    return {
      reason: "choose_model",
      label: i18n.t("common:lib.providers.slot.chooseModel"),
      provider: blocked?.provider ?? null,
    };
  }
  if (blocked) return slotStatus(blocked, providers);
  return { reason: "choose_model", label: i18n.t("common:lib.providers.slot.chooseModel"), provider: null };
}

/**
 * Whether a capability only OpenAI serves today (voice mode, dictation,
 * read-aloud) can run: OpenAI must be active (plan 47 §3.6). While the list
 * is loading the answer is "available": the bridge refuses the call anyway,
 * and a button greyed out for a second on every page load reads as broken.
 */
export function speechCapability(providers: readonly Provider[] | null | undefined): ProviderCapability {
  if (!providers) return { available: true, reason: null };
  const openai = providers.find((provider) => provider.id === SPEECH_PROVIDER_ID);
  if (openai?.state === "active") return { available: true, reason: null };
  const name = openai?.name.trim() || "OpenAI";
  return {
    available: false,
    reason:
      openai?.state === "broken"
        ? `Needs a working ${name} key: replace it in Settings`
        : `Needs ${name} turned on in Settings → Providers`,
  };
}
