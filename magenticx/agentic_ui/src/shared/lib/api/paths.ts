/**
 * Base URL prefixes for every bridge API surface.
 *
 * Kept in one leaf module (imports nothing) so the domain API modules can each
 * deep-import just the prefixes they need without pulling in a sibling domain —
 * which is what would create an import cycle through the folder barrel.
 */

const API_BASE_PATH = "/api/v1";
export const AUTH_BASE_PATH = `${API_BASE_PATH}/auth`;
export const CATALOG_BASE_PATH = `${API_BASE_PATH}/catalog`;
export const AGENTS_BASE_PATH = `${API_BASE_PATH}/agents`;
export const PREFERENCES_BASE_PATH = `${API_BASE_PATH}/preferences`;
export const NOTIFICATIONS_BASE_PATH = `${API_BASE_PATH}/notifications`;
export const CONVERSATIONS_BASE_PATH = `${API_BASE_PATH}/conversations`;
export const CONVERSATION_GROUPS_BASE_PATH = `${API_BASE_PATH}/conversation-groups`;
export const MESSAGES_BASE_PATH = `${API_BASE_PATH}/messages`;
export const ATTACHMENTS_BASE_PATH = `${API_BASE_PATH}/attachments`;
export const INFERENCE_BASE_PATH = `${API_BASE_PATH}/inference`;
export const SPEECH_BASE_PATH = `${API_BASE_PATH}/speech`;
export const VOICE_BASE_PATH = `${API_BASE_PATH}/voice`;
export const SHARED_CONVERSATIONS_BASE_PATH = `${API_BASE_PATH}/shared-conversations`;
export const SEARCH_BASE_PATH = `${API_BASE_PATH}/search`;
export const SKILLS_BASE_PATH = `${API_BASE_PATH}/skills`;
// The Plugins page (plan 39): per-user MCP server installs.
export const PLUGINS_BASE_PATH = `${API_BASE_PATH}/plugins`;
export const MEMORIES_BASE_PATH = `${API_BASE_PATH}/memories`;
export const SCHEDULED_TASKS_BASE_PATH = `${API_BASE_PATH}/scheduled-tasks`;
export const USAGE_BASE_PATH = `${API_BASE_PATH}/usage`;
export const EXPORT_BASE_PATH = `${API_BASE_PATH}/export`;
export const ACCOUNT_BASE_PATH = `${API_BASE_PATH}/account`;
export const PROBLEMS_BASE_PATH = `${API_BASE_PATH}/problems`;
export const COMMANDS_BASE_PATH = `${API_BASE_PATH}/commands`;
export const WORKFLOWS_BASE_PATH = `${API_BASE_PATH}/workflows`;
export const WORKFLOW_RUNS_BASE_PATH = `${API_BASE_PATH}/workflow-runs`;
// Async sub-agent tasks (plan 41) — cancel, resume, and the per-task socket.
export const TASKS_BASE_PATH = `${API_BASE_PATH}/tasks`;
// Site icons for source chips and citations, fetched by the bridge (never by the browser).
export const FAVICONS_BASE_PATH = `${API_BASE_PATH}/favicons`;
// Live pages the agents made: the address of one, and its files as a zip.
export const LIVE_PAGES_BASE_PATH = `${API_BASE_PATH}/pages`;
export const REMOTE_IMAGES_BASE_PATH = `${API_BASE_PATH}/remote-images`;
// LLM providers and per-user model keys (plan 47).
export const PROVIDERS_BASE_PATH = `${API_BASE_PATH}/providers`;

/**
 * Where a user's own photo is served, or `undefined` without one. Versioned by
 * when it was set, so the browser may cache it forever and a new photo is a
 * new URL. Built here — at the edge — so every avatar on screen just reads
 * `avatarUrl`.
 */
export function avatarPathFor(userId: string, avatarUpdatedAt: unknown): string | undefined {
  if (!userId || typeof avatarUpdatedAt !== "string" || !avatarUpdatedAt) return undefined;
  const version = Date.parse(avatarUpdatedAt);
  if (!Number.isFinite(version)) return undefined;
  return `${ACCOUNT_BASE_PATH}/${encodeURIComponent(userId)}/avatar?v=${version}`;
}
