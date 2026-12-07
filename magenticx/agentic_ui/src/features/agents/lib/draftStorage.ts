/**
 * The builder's autosave: the draft in `localStorage` under
 * `agent-draft:<userId>:<agentId|new>`, so a closed tab, a reload or a Back
 * press is not the end of an hour's work. The Tools tab's MCP picks ride with
 * it (`mcpPicks`): they are not part of the draft (`builderMcpTools.ts` says
 * why), but they are unsaved work all the same. An entry without them (an
 * older build's) restores with none.
 *
 * Purely a convenience: every access is wrapped, and a browser that blocks
 * storage (private mode, a full quota, a policy) simply gets no restore banner.
 * A stored entry is checked for shape before it is offered — it was written by
 * some earlier build of this page, or by hand.
 */
import type { AgentDraft } from "@/shared/lib/types";
import type { McpPicks } from "./builderMcpTools";

export type StoredDraft = { savedAt: number; draft: AgentDraft; mcpPicks: McpPicks };

export const draftStorageKey = (userId: string, agentId: string | null) =>
  `agent-draft:${userId}:${agentId || "new"}`;

const looksLikeDraft = (value: unknown): value is AgentDraft => {
  if (!value || typeof value !== "object") return false;
  const draft = value as Record<string, unknown>;
  return (
    typeof draft.name === "string" &&
    typeof draft.prompt === "string" &&
    typeof draft.model === "string" &&
    Array.isArray(draft.tools) &&
    Array.isArray(draft.skills) &&
    Array.isArray(draft.subagents) &&
    Array.isArray(draft.files)
  );
};

/** Picks are `server/tool` → on/off; anything else in the entry is dropped, not trusted. */
const storedPicks = (value: unknown): McpPicks => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const picks: Record<string, boolean> = {};
  for (const [key, on] of Object.entries(value as Record<string, unknown>)) {
    if (typeof on === "boolean" && /^[^/]+\/.+$/.test(key)) picks[key] = on;
  }
  return picks;
};

export function readStoredDraft(key: string): StoredDraft | null {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; draft?: unknown; mcpPicks?: unknown };
    if (typeof parsed?.savedAt !== "number" || !looksLikeDraft(parsed.draft)) return null;
    return { savedAt: parsed.savedAt, draft: parsed.draft, mcpPicks: storedPicks(parsed.mcpPicks) };
  } catch {
    return null;
  }
}

export function writeStoredDraft(
  key: string,
  draft: AgentDraft,
  savedAt = Date.now(),
  mcpPicks: McpPicks = {},
): void {
  try {
    window.localStorage.setItem(key, JSON.stringify({ savedAt, draft, mcpPicks }));
  } catch {
    // Storage blocked or full: the page works the same, only without a restore.
  }
}

export function clearStoredDraft(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    // Nothing to clear where nothing could be stored.
  }
}

// The banner's time ("10:42", "Mon 10:42"): shared with the workflow builder's restore banner.
export { formatSavedAt } from "@/shared/lib/savedAt";
