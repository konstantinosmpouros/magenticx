import type { Workflow } from "@/shared/lib/types";

/**
 * The draft-vs-live fields of a `Workflow` (plan 50 R5) for test fixtures: a
 * published workflow whose draft is the live spec, live at `version`.
 */
export const r5Fields = (
  version: number | null,
  over: Partial<Workflow> = {},
): Pick<Workflow, "draft" | "draftRev" | "liveVersionNo" | "unpublishedChanges" | "origin" | "notify"> => ({
  draft: null,
  draftRev: 0,
  liveVersionNo: version,
  unpublishedChanges: null,
  origin: "user",
  notify: { mode: "never", email: false },
  ...over,
});
