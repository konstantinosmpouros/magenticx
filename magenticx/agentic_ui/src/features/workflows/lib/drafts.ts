/**
 * Which workflows are drafts, and which have changes not yet live — read off
 * a list row (plan 50). Pure, so the Automations page, the sidebar and the
 * workflow pickers all draw the line in the same place.
 */
import type { Workflow } from "@/shared/lib/types";

/**
 * A draft the Workflow builder made in a chat that its owner has not saved
 * yet (`origin: agent`, `status: draft`). The Automations page lists it as a
 * draft row; the sidebar and the workflow pickers leave it out until it is
 * saved (it is not one of "your workflows" yet).
 */
export const isUnsavedAgentDraft = (workflow: Pick<Workflow, "origin" | "status">): boolean =>
  workflow.origin === "agent" && workflow.status === "draft";

/** The workflows that are the user's own: every row but an unsaved agent draft. */
export const savedWorkflows = <T extends Pick<Workflow, "origin" | "status">>(workflows: readonly T[]): T[] =>
  workflows.filter((workflow) => !isUnsavedAgentDraft(workflow));

/**
 * Published, and its draft has moved on since (`unpublishedChanges` from the
 * list): the row's "Unpublished changes" marker. A never-published workflow
 * says "Not live yet" instead, so it never gets the marker.
 */
export const hasUnpublishedChanges = (
  workflow: Pick<Workflow, "liveVersionNo" | "unpublishedChanges">,
): boolean => workflow.liveVersionNo !== null && workflow.unpublishedChanges === true;
