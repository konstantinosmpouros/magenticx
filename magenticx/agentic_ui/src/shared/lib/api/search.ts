/**
 * Workspace search API — cross-entity search over the signed-in user's active
 * workspace.
 */
import type { WorkspaceSearchResult } from "../types";
import { requestJson } from "../http";
import { WorkspaceSearchResultListSchema } from "../schemas";
import { SEARCH_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

/**
 * Search the signed-in user's active workspace data. `signal` lets the search
 * panel abort a query the user has already typed past (plan 45), so an older,
 * slower answer never costs the server or the client any further work.
 */
export async function searchWorkspace(
  userId: string,
  query: string,
  limit: number = 20,
  signal?: AbortSignal,
): Promise<WorkspaceSearchResult[]> {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
  });
  return requestJson(`${SEARCH_BASE_PATH}/${encodeURIComponent(userId)}?${params.toString()}`, {
    schema: WorkspaceSearchResultListSchema,
    fallbackMessage: i18n.t("common:errors.api.failedSearchWorkspace"),
    signal,
  });
}
