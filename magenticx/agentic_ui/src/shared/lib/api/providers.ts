/**
 * LLM providers and per-user model keys (plan 47 §5, bridge → UI): the
 * provider list with each one's state, the key writes (save, test, on/off,
 * remove), the picker list of models, an agent's per-slot model choice and
 * the embedding model conversation search runs on.
 *
 * The bridge speaks camelCase on this edge, so the Zod schemas in
 * `../schemas` are the app shapes. Every write is CSRF-protected. A key write
 * (save, remove) may answer `403 {detail: {code: "step_up_required"}}`;
 * `shared/hooks/useStepUp` turns that into the fresh sign-in and the one
 * retry, so nothing here retries.
 *
 * Secrets: the key travels only in the body of the request that saves it, and
 * is never logged, cached or put in a URL here. No response carries it back.
 */
import type {
  AgentModelChoice,
  AgentModelChoiceUpdate,
  CustomServerCreate,
  CustomServerUpdate,
  EmbeddingModelChoice,
  Provider,
  ProviderModelGroup,
} from "../types";
import { requestJson, requestVoid } from "../http";
import {
  AgentModelChoiceSchema,
  EmbeddingModelChoiceSchema,
  ProviderModelsResponseSchema,
  ProviderSchema,
  ProvidersResponseSchema,
} from "../schemas";
import { AGENTS_BASE_PATH, PROVIDERS_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

const providersUrl = (userId: string, ...rest: string[]) =>
  [`${PROVIDERS_BASE_PATH}/${encodeURIComponent(userId)}`, ...rest.map(encodeURIComponent)].join("/");

// Statuses whose own words beat the bridge's generic ones. A 403 that is a
// step-up is caught by useStepUp before it is ever shown; a 422 rejected key
// is shown in the form itself (`isProviderKeyRejected`).
// Getters: read when an error is shown, in the interface language of that moment.
const KEY_ERRORS: Partial<Record<number, string>> = {
  get 429() {
    return i18n.t("common:errors.api.tooManyTriesPleaseWait");
  },
  get 503() {
    return i18n.t("common:errors.api.savedKeysCanTReached");
  },
};

/** Every provider the platform offers, with this user's state for each. */
export async function getProviders(userId: string): Promise<Provider[]> {
  const wire = await requestJson(providersUrl(userId), {
    schema: ProvidersResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadProviders"),
  });
  return wire.providers;
}

/**
 * Save (or replace) a provider's key; the bridge tests it at once and turns a
 * key that passes on. A key the provider refuses is not stored: `422 {detail:
 * {code: "provider_key_rejected", message, providerMessage}}`. `workspaceId`
 * (Anthropic only) is sent when given; null clears it.
 */
export async function saveProviderKey(
  userId: string,
  providerId: string,
  apiKey: string,
  workspaceId?: string | null,
): Promise<Provider> {
  return requestJson(providersUrl(userId, providerId, "key"), {
    method: "PUT",
    csrf: true,
    body: workspaceId === undefined ? { apiKey } : { apiKey, workspaceId },
    schema: ProviderSchema,
    errorMessages: KEY_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedSaveKey"),
  });
}

/** Run the provider's test call again: updates the state and the model list. */
export async function testProvider(userId: string, providerId: string): Promise<Provider> {
  return requestJson(providersUrl(userId, providerId, "test"), {
    method: "POST",
    csrf: true,
    schema: ProviderSchema,
    errorMessages: KEY_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.testCouldNotRun"),
  });
}

/**
 * Turn a provider on or off. On needs a passed test (`409
 * provider_not_validated`); off is immediate and needs no fresh sign-in.
 */
export async function setProviderEnabled(
  userId: string,
  providerId: string,
  enabled: boolean,
): Promise<Provider> {
  return requestJson(providersUrl(userId, providerId), {
    method: "PATCH",
    csrf: true,
    body: { enabled },
    schema: ProviderSchema,
    errorMessages: {
      ...KEY_ERRORS,
      409: i18n.t("common:errors.api.testKeyFirstProviderTurns"),
    },
    fallbackMessage: enabled ? i18n.t("common:errors.api.failedTurnProvider") : i18n.t("common:errors.api.failedTurnProviderOff"),
  });
}

/** Remove the key and the provider's row; its models stop working at once. */
export async function removeProvider(userId: string, providerId: string): Promise<void> {
  await requestVoid(providersUrl(userId, providerId), {
    method: "DELETE",
    csrf: true,
    errorMessages: KEY_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedRemoveProvider"),
  });
}

// ---------------------------------------------------------------------------
// Custom model servers (plan 47 §3.12): an OpenAI-compatible server the user
// adds themselves. Its provider id is `endpoint:custom-<hex>`; these routes
// take the server id (`custom-<hex>`). The key, test and on/off use the
// generic provider routes above with the provider id.
// ---------------------------------------------------------------------------
const customServerUrl = (userId: string, ...rest: string[]) => providersUrl(userId, "custom-servers", ...rest);

// The server's own words (an https address, a public one, a taken name) are
// the bridge's `detail.message`, shown as they are; these are only for the
// statuses without one.
const SERVER_ERRORS: Partial<Record<number, string>> = {
  get 409() {
    return i18n.t("common:errors.api.youHave10CustomServers");
  },
  get 429() {
    return KEY_ERRORS[429];
  },
  get 503() {
    return KEY_ERRORS[503];
  },
};

/**
 * Add a custom server; the bridge tests it at once (`GET {base}/models`). An
 * `apiKey` makes it a key write, which needs the fresh sign-in. Errors: 422
 * `custom_server_url_invalid` / `custom_server_name_taken` /
 * `provider_key_rejected`, 409 `custom_server_limit`.
 */
export async function createCustomServer(userId: string, server: CustomServerCreate): Promise<Provider> {
  const body: CustomServerCreate = { name: server.name, baseUrl: server.baseUrl };
  if (server.apiKey) body.apiKey = server.apiKey;
  return requestJson(customServerUrl(userId), {
    method: "POST",
    csrf: true,
    body,
    schema: ProviderSchema,
    errorMessages: SERVER_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedAddServer"),
  });
}

/**
 * Rename a custom server or move it to another base URL. A new URL with a
 * saved key needs the fresh sign-in (the key would go to the new address), and
 * the server is tested again and switched off.
 */
export async function updateCustomServer(
  userId: string,
  serverId: string,
  update: CustomServerUpdate,
): Promise<Provider> {
  return requestJson(customServerUrl(userId, serverId), {
    method: "PATCH",
    csrf: true,
    body: update,
    schema: ProviderSchema,
    errorMessages: KEY_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedSaveServer"),
  });
}

/**
 * Set (or clear, with null) the context window of one model the server
 * listed: a model with no known window is not offered until it has one.
 */
export async function setCustomServerModelContext(
  userId: string,
  serverId: string,
  model: string,
  contextWindow: number | null,
): Promise<Provider> {
  return requestJson(customServerUrl(userId, serverId, "models"), {
    method: "PATCH",
    csrf: true,
    body: { model, contextWindow },
    schema: ProviderSchema,
    errorMessages: { 429: KEY_ERRORS[429] },
    fallbackMessage: i18n.t("common:errors.api.failedSaveContextWindow"),
  });
}

/** Remove a custom server and its key (fresh sign-in); its models stop working at once. */
export async function removeCustomServer(userId: string, serverId: string): Promise<void> {
  await requestVoid(customServerUrl(userId, serverId), {
    method: "DELETE",
    csrf: true,
    errorMessages: KEY_ERRORS,
    fallbackMessage: i18n.t("common:errors.api.failedRemoveServer"),
  });
}

/** The picker list: the models of the user's active providers, grouped, newest first. */
export async function getProviderModels(userId: string): Promise<ProviderModelGroup[]> {
  const wire = await requestJson(providersUrl(userId, "models"), {
    schema: ProviderModelsResponseSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadModels"),
  });
  return wire.providers.filter((group) => group.models.length > 0);
}

/**
 * The embedding model conversation search runs on (the bridge picks one when
 * OpenAI or Google turns on), whether it can run now, how many messages still
 * wait to be indexed, and the models it can be changed to.
 */
export async function getEmbeddingModel(userId: string): Promise<EmbeddingModelChoice> {
  return requestJson(providersUrl(userId, "embedding-model"), {
    schema: EmbeddingModelChoiceSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadSearchModel"),
  });
}

/**
 * Change the search model to one of the offered ones: every message is
 * embedded again with it, in the background (the same one again changes
 * nothing). A model no active provider offers → `422 {detail: {code:
 * "embedding_model_unavailable"}}`.
 */
export async function setEmbeddingModel(userId: string, spec: string): Promise<EmbeddingModelChoice> {
  return requestJson(providersUrl(userId, "embedding-model"), {
    method: "PUT",
    csrf: true,
    body: { spec },
    schema: EmbeddingModelChoiceSchema,
    errorMessages: {
      429: KEY_ERRORS[429],
      422: i18n.t("common:errors.api.modelNoLongerOfferedBy"),
    },
    fallbackMessage: i18n.t("common:errors.api.failedChangeSearchModel"),
  });
}

const agentModelUrl = (userId: string, agentId: string) =>
  `${AGENTS_BASE_PATH}/${encodeURIComponent(userId)}/${encodeURIComponent(agentId)}/model`;

/** An agent's model slots with this user's choices, and whether it can run now. */
export async function getAgentModelChoice(userId: string, agentId: string): Promise<AgentModelChoice> {
  return requestJson(agentModelUrl(userId, agentId), {
    schema: AgentModelChoiceSchema,
    fallbackMessage: i18n.t("common:errors.api.failedLoadAgentSModel"),
  });
}

/**
 * Change an agent's models for this user: some slots, or every slot at once
 * (`{all}`); null goes back to the default. A model outside the user's
 * active providers → `422 {detail: {code: "model_provider_inactive"}}`.
 */
export async function setAgentModelChoice(
  userId: string,
  agentId: string,
  update: AgentModelChoiceUpdate,
): Promise<AgentModelChoice> {
  return requestJson(agentModelUrl(userId, agentId), {
    method: "PUT",
    csrf: true,
    body: update,
    schema: AgentModelChoiceSchema,
    errorMessages: {
      422: i18n.t("common:errors.api.modelSProviderNotPick"),
    },
    fallbackMessage: i18n.t("common:errors.api.failedSaveModel"),
  });
}

