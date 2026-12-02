/**
 * Catalog reads that are not agent-specific: the models and built-in tools an agent may have (the builder's pickers), and the
 * personalized new-chat starter suggestions.
 */
import type { AgentModelOption, BuiltinToolInfo } from "../types";
import { requestJson } from "../http";
import {
  AgentModelOptionListSchema,
  BuiltinToolInfoListSchema,
  SuggestionsSchema,
} from "../schemas";
import { CATALOG_BASE_PATH } from "./paths";

// The models a user agent may run on, in the server's order; one is the default.
export async function getAgentModels(): Promise<AgentModelOption[]> {
  return requestJson(`${CATALOG_BASE_PATH}/models`, {
    schema: AgentModelOptionListSchema,
    fallbackMessage: "Failed to fetch the models",
  });
}

// The built-in tools every agent has, with how each one's approval behaves.
export async function getBuiltinTools(): Promise<BuiltinToolInfo[]> {
  return requestJson(`${CATALOG_BASE_PATH}/builtin-tools`, {
    schema: BuiltinToolInfoListSchema,
    fallbackMessage: "Failed to fetch the built-in tools",
  });
}

// Fetch personalized starter suggestions for a new chat.
export async function getSuggestions(userId: string, agentId?: string | null): Promise<string[]> {
  const query = agentId ? `?agentId=${encodeURIComponent(agentId)}` : "";
  return requestJson(`${CATALOG_BASE_PATH}/${userId}/suggestions${query}`, {
    schema: SuggestionsSchema,
    fallbackMessage: "Failed to fetch suggestions",
  });
}
