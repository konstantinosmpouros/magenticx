/**
 * Draft vs live (plan 50 R5): what the builder's header says about the draft
 * and the Publish button, from the autosave's state. Pure, so the state
 * machine is tested on its own.
 *
 *   unsaved ──1.5 s / Ctrl S / blur / leave──▶ saving ──200──▶ saved
 *      ▲                                          │
 *      └────────────── an edit ◀──────────────────┤ other error ▶ error (retried on the next edit or a click)
 *                                                 └ 409 stale_draft ▶ conflict (autosave stops; reload prompt)
 */
import type { WorkflowSaveStatus } from "@/shared/lib/types";

/** Quiet time after the last edit before the draft is saved on the server (plan 50 D1). */
export const DRAFT_AUTOSAVE_MS = 1500;

/**
 * The save status the header shows. `exists`: the workflow is on the server
 * (a new one is created by its first autosave). A never-saved, untouched
 * workflow shows nothing (`none`).
 */
export function saveStatusOf({
  dirty,
  saving,
  failed,
  conflict,
  exists,
}: {
  dirty: boolean;
  saving: boolean;
  failed: boolean;
  conflict: boolean;
  exists: boolean;
}): WorkflowSaveStatus {
  if (conflict) return "conflict";
  if (saving) return "saving";
  if (dirty) return failed ? "error" : "unsaved";
  return exists ? "saved" : "none";
}

/** The status's words, and its tooltip ("Draft saved · live: v3" / "· never published"). */
export function saveStatusText(
  status: WorkflowSaveStatus,
  liveVersionNo: number | null,
): { label: string; tip: string } {
  const live = liveVersionNo !== null ? `live: v${liveVersionNo}` : "never published";
  switch (status) {
    case "conflict":
      return { label: "Changed elsewhere", tip: "Saved in another tab or window · reload to continue" };
    case "saving":
      return { label: "Saving…", tip: `Saving the draft · ${live}` };
    case "error":
      return { label: "Not saved", tip: "The draft couldn't be saved · click to try again" };
    case "unsaved":
      return { label: "Unsaved changes", tip: "Save now · Ctrl S" };
    default:
      return { label: "Saved", tip: `Draft saved · ${live}` };
  }
}

/**
 * The Publish button: its label ("Publish" before the first, "Publish v4"
 * after), whether it can be pressed, and its tooltip saying why not.
 * `errors`: blocking issues the builder shows; `unpublished`: the draft
 * differs from live (a never-published workflow always has something to publish).
 */
export function publishState({
  exists,
  liveVersionNo,
  latestVersionNo,
  unpublished,
  errors,
  publishing,
}: {
  exists: boolean;
  liveVersionNo: number | null;
  latestVersionNo: number | null;
  unpublished: boolean;
  errors: number;
  publishing: boolean;
}): { label: string; enabled: boolean; tip: string } {
  const next = (latestVersionNo ?? 0) + 1;
  const label = publishing ? "Publishing…" : liveVersionNo === null ? "Publish" : `Publish v${next}`;
  if (publishing) return { label, enabled: false, tip: "Publishing the draft" };
  if (errors > 0) return { label, enabled: false, tip: `Fix ${errors} issue${errors === 1 ? "" : "s"} to publish` };
  if (!exists) return { label, enabled: false, tip: "Add a step first: the draft saves itself, then you can publish it" };
  if (liveVersionNo !== null && !unpublished)
    return { label, enabled: false, tip: `Nothing new to publish · live is version ${liveVersionNo}` };
  return {
    label,
    enabled: true,
    tip: liveVersionNo === null ? "Make this draft the live version" : `Make this draft the live version (v${next})`,
  };
}
