// ------------------------------------------------------
// LLM providers and per-user model keys (plan 47)
// ------------------------------------------------------
// The bridge speaks camelCase on this edge, so the wire contracts in
// `../schemas` are the app shapes and are re-exported as they are. No type here
// ever holds a key: a saved one is at most a hint (its last characters), and
// only inside the fresh-sign-in window. The value a user types lives only in
// the key form's state and in the body of the one request that saves it.
import type { ModelSlotReason, PROVIDER_BLOCK_CODES, ProviderState } from "../schemas";

export type {
  AgentModelChoice,
  AgentModelSlot,
  ContextSource,
  CustomServerModel,
  EmbeddingModelChoice,
  EmbeddingModelGroup,
  EmbeddingModelOption,
  EmbeddingModelState,
  ModelSlotReason,
  Provider,
  ProviderModel,
  ProviderModelGroup,
  ProviderState,
} from "../schemas";

/** Why a run was refused before it started (409 / 428 on a model-backed route). */
export type ProviderBlockCode = (typeof PROVIDER_BLOCK_CODES)[number];

/**
 * A run (or a trial) that cannot start because a provider its models need is
 * not active. `providers` are ids (`openai`, `endpoint:vllm`); empty with
 * `provider_key_missing` (no provider is active at all).
 */
export type ProviderBlock = {
  code: ProviderBlockCode;
  providers: string[];
  agentId: string | null;
};

/**
 * A block in words, as the composer's and Try it's banner shows it, led by the
 * marks of every provider it names (the main agent's and its sub-agents' can
 * differ), plus `action`: the one-line "what to do" a disabled run control
 * shows as its tooltip.
 */
export type ProviderBlockCopy = { title: string; description: string; providers: string[]; action: string };

/**
 * What the model picker needs of a model: its spec and name, plus the facts it
 * shows beside the name — its context window and whether it reasons, or, for
 * an embedding model, the length of its vectors.
 */
export type ModelPickerModel = {
  spec: string;
  name: string;
  contextWindow?: number | null;
  reasoning?: boolean;
  dimensions?: number | null;
};

/** A provider's models in the picker. */
export type ModelPickerGroup = { id: string; name: string; models: readonly ModelPickerModel[] };

/** A change to an agent's per-slot models: some slots (null = back to default), or every slot at once. */
export type AgentModelChoiceUpdate = { slots: Record<string, string | null> } | { all: string | null };

/** Whether a capability that only one provider serves (voice, dictation, read-aloud) can run, and why not. */
export type ProviderCapability = { available: boolean; reason: string | null };

/** The short status a model slot or an agent shows when its provider is not usable. */
export type ModelSlotStatus = {
  reason: ModelSlotReason | "choose_model";
  /** "Needs OpenAI · off", "Needs Anthropic · key rejected", "Choose a model". */
  label: string;
  /** The provider it is about (for its logo), when one is known. */
  provider: string | null;
};

/** A provider's state as the Settings row shows it. */
export type ProviderStateChip = {
  state: ProviderState;
  label: string;
  tone: "muted" | "neutral" | "positive" | "destructive";
};

/** A new custom server (plan 47 §3.12): its name, its https base URL and, optionally, its key. */
export type CustomServerCreate = { name: string; baseUrl: string; apiKey?: string };

/** An edit of a custom server: its name and/or its base URL (the key has its own write). */
export type CustomServerUpdate = { name?: string; baseUrl?: string };
