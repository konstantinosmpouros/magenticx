/**
 * Catalog reads that are not agent-specific: the built-in tools an agent may
 * have (the builder's pickers), and the personalized new-chat starter
 * suggestions. The models an agent may run on are the user's own (plan 47):
 * `getProviderModels` in `./providers`.
 */
import type { BuiltinToolInfo } from "../types";
import { requestJson } from "../http";
import { BuiltinToolInfoListSchema, SuggestionsSchema } from "../schemas";
import { CATALOG_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

// The built-in tools every agent has, with how each one's approval behaves.
export async function getBuiltinTools(): Promise<BuiltinToolInfo[]> {
  return requestJson(`${CATALOG_BASE_PATH}/builtin-tools`, {
    schema: BuiltinToolInfoListSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchBuiltTools"),
  });
}

// Fetch personalized starter suggestions for a new chat.
export async function getSuggestions(userId: string, agentId?: string | null): Promise<string[]> {
  const query = agentId ? `?agentId=${encodeURIComponent(agentId)}` : "";
  return requestJson(`${CATALOG_BASE_PATH}/${userId}/suggestions${query}`, {
    schema: SuggestionsSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchSuggestions"),
  });
}
