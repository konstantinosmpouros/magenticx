/**
 * Per-browser memory for the run view's graph orientation (plan 50 R3).
 *
 * The run view's canvas menu turns the graph without saving a workflow
 * version; the choice is kept here per workflow id so a refresh or reopen
 * shows it the same way. One small, bounded map in localStorage; nothing
 * user-identifying, only workflow ids and "LR" / "TB".
 */
import type { WorkflowLayoutDirection } from "@/shared/lib/types";

const STORAGE_KEY = "mx_workflow_view_direction";
/** The most workflows remembered; the oldest choice is dropped first. */
export const MAX_REMEMBERED_WORKFLOWS = 100;
const MAX_ID_LENGTH = 128;

type Stored = Record<string, WorkflowLayoutDirection>;

const isDirection = (value: unknown): value is WorkflowLayoutDirection => value === "LR" || value === "TB";
const validId = (id: string) => id.length > 0 && id.length <= MAX_ID_LENGTH;

/** The stored map, each entry checked; anything malformed reads as empty. */
function readAll(): Stored {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Stored = {};
    for (const [id, direction] of Object.entries(parsed as Record<string, unknown>)) {
      if (validId(id) && isDirection(direction)) out[id] = direction;
    }
    return out;
  } catch {
    return {};
  }
}

/** The orientation last chosen in the run view for this workflow, or null. */
export function loadWorkflowViewDirection(workflowId: string): WorkflowLayoutDirection | null {
  if (!validId(workflowId)) return null;
  return readAll()[workflowId] ?? null;
}

/** Remember the run view's orientation for this workflow (most recent last, bounded). */
export function saveWorkflowViewDirection(workflowId: string, direction: WorkflowLayoutDirection): void {
  if (!validId(workflowId) || !isDirection(direction)) return;
  const all = readAll();
  delete all[workflowId];
  all[workflowId] = direction;
  const ids = Object.keys(all);
  for (const id of ids.slice(0, Math.max(0, ids.length - MAX_REMEMBERED_WORKFLOWS))) delete all[id];
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // localStorage unavailable or full: the choice still holds for this document
  }
}

/**
 * The run view's desktop orientation: the stored choice, else the spec's
 * saved direction, else left → right. (A phone always draws top → bottom.)
 */
export function resolveWorkflowViewDirection(
  stored: WorkflowLayoutDirection | null,
  specDirection: WorkflowLayoutDirection | null | undefined,
): WorkflowLayoutDirection {
  return stored ?? specDirection ?? "LR";
}
