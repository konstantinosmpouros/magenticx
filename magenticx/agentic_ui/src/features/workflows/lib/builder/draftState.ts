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

import { wt } from "@/features/workflows/lib/i18n";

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
  const live =
    liveVersionNo !== null ? wt("draft.live", { version: liveVersionNo }) : wt("draft.neverPublished");
  switch (status) {
    case "conflict":
      return { label: wt("draft.conflict.label"), tip: wt("draft.conflict.tip") };
    case "saving":
      return { label: wt("draft.saving.label"), tip: wt("draft.saving.tip", { live }) };
    case "error":
      return { label: wt("draft.error.label"), tip: wt("draft.error.tip") };
    case "unsaved":
      return { label: wt("draft.unsaved.label"), tip: wt("draft.unsaved.tip") };
    default:
      return { label: wt("draft.saved.label"), tip: wt("draft.saved.tip", { live }) };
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
  const label = publishing
    ? wt("publish.publishing")
    : liveVersionNo === null
      ? wt("publish.label")
      : wt("publish.labelVersion", { version: next });
  if (publishing) return { label, enabled: false, tip: wt("publish.tip.publishing") };
  if (errors > 0) return { label, enabled: false, tip: wt("publish.tip.fixIssues", { count: errors }) };
  if (!exists) return { label, enabled: false, tip: wt("publish.tip.addStep") };
  if (liveVersionNo !== null && !unpublished)
    return { label, enabled: false, tip: wt("publish.tip.nothingNew", { version: liveVersionNo }) };
  return {
    label,
    enabled: true,
    tip: liveVersionNo === null ? wt("publish.tip.makeLive") : wt("publish.tip.makeLiveVersion", { version: next }),
  };
}
