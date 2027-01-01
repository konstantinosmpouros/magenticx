/**
 * Which workflows are drafts, and which have changes not yet live — read off
 * a list row (plan 50). Pure.
 */
import type { Workflow } from "@/shared/lib/types";

/**
 * A draft an agent made in a chat that is not one of the user's workflows
 * (`origin: agent`, `status: draft`): no list has it. Only an old answer's card
 * opens one, to be saved or discarded.
 */
export const isUnsavedAgentDraft = (workflow: Pick<Workflow, "origin" | "status">): boolean =>
  workflow.origin === "agent" && workflow.status === "draft";

/**
 * Published, and its draft has moved on since (`unpublishedChanges` from the
 * list): the row's "Unpublished changes" marker. A never-published workflow
 * says "Not live yet" instead, so it never gets the marker.
 */
export const hasUnpublishedChanges = (
  workflow: Pick<Workflow, "liveVersionNo" | "unpublishedChanges">,
): boolean => workflow.liveVersionNo !== null && workflow.unpublishedChanges === true;
