/**
 * Opening a new chat with its composer pre-set (plan 50 R10): the workflow
 * start page's "Build it with the agent" navigates to "/" with the draft in
 * the route state (`composeDraft`); the chat shell puts it in the composer
 * once and drops it from the history entry. Route state, not the query: the
 * draft is never in a URL that is shared or reloaded.
 */

/** The route state that carries the draft. */
export type ComposeDraftState = { composeDraft: string };

/** The draft a route state carries, or null. */
export function composeDraftOf(state: unknown): string | null {
  const draft = (state as Partial<ComposeDraftState> | null)?.composeDraft;
  return typeof draft === "string" && draft ? draft : null;
}

/** `navigate("/", { state: composeDraftState("/workflow ") })`. */
export const composeDraftState = (draft: string): ComposeDraftState => ({ composeDraft: draft });

/** The `/workflow` command, as "Describe it" pre-sets it: the user types what follows. */
export const WORKFLOW_COMPOSE_DRAFT = "/workflow ";
