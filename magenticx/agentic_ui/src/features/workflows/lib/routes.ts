/**
 * The workflow view's URLs, in one place (plan 38, step 2).
 *
 *   /workflows/:workflowId                  a workflow, showing its latest run
 *   /workflows/:workflowId/runs/:runId      …showing that run
 *   /workflows/new                          the new-workflow start page (plan 50 R1)
 *   /workflows/new?blank=1                  …the builder on an empty canvas
 *   /workflows/new?template=<id>            …the builder seeded from a starter template
 *   /workflows/:workflowId/edit             the builder, editing one
 *   /workflows/:workflowId/edit?panel=history   …with its History panel open
 *   /workflows/:workflowId/edit?from=chat       …a Workflow builder draft opened from its chat tile
 *
 * There is no "/workflows" index: workflows are listed (and created) on the
 * Automations page's Workflows area (`/automations?view=workflows`), with a
 * quick-access list in the sidebar. Prefix-matched, so the shell treats every
 * sub-route as the same page.
 */
import type { WorkflowNewStart } from "@/shared/lib/types";

export const WORKFLOWS_PATH = "/workflows";

/** `/workflows/new`'s segment: never a workflow id (ids are server-made UUIDs). */
const NEW_SEGMENT = "new";

/** Whether a pathname is the workflow view (any workflow, any run). */
export const isWorkflowsPath = (pathname: string): boolean =>
  pathname === WORKFLOWS_PATH || pathname.startsWith(`${WORKFLOWS_PATH}/`);

/** The workflow id in a workflow-view pathname, or null elsewhere. */
export const workflowIdFromPath = (pathname: string): string | null => {
  if (!pathname.startsWith(`${WORKFLOWS_PATH}/`)) return null;
  const segment = pathname.slice(WORKFLOWS_PATH.length + 1).split("/")[0];
  if (!segment || segment === NEW_SEGMENT) return null;
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
};

export const workflowPath = (workflowId: string): string =>
  `${WORKFLOWS_PATH}/${encodeURIComponent(workflowId)}`;

export const workflowRunPath = (workflowId: string, runId: string): string =>
  `${workflowPath(workflowId)}/runs/${encodeURIComponent(runId)}`;

/** The new-workflow start page: Blank, Describe it (R10) and the templates. */
export const newWorkflowPath = (): string => `${WORKFLOWS_PATH}/${NEW_SEGMENT}`;

/** `/workflows/new`'s query: `?blank=1` opens the empty builder, `?template=<id>` a seeded one. */
export const BLANK_PARAM = "blank";
export const TEMPLATE_PARAM = "template";

/** The builder on a new, empty workflow (the start page's Blank). */
export const blankWorkflowPath = (): string => `${newWorkflowPath()}?${BLANK_PARAM}=1`;

/** The builder on a new workflow seeded from a starter template. */
export const workflowTemplatePath = (templateId: string): string =>
  `${newWorkflowPath()}?${TEMPLATE_PARAM}=${encodeURIComponent(templateId)}`;

/**
 * What `/workflows/new` opens for its query: a template wins over `blank`;
 * neither (or an empty template id) is the start page. Whether the template
 * exists is the caller's check (an unknown id falls back to the start page).
 */
export function workflowNewStart(params: URLSearchParams): WorkflowNewStart {
  const templateId = params.get(TEMPLATE_PARAM)?.trim();
  if (templateId) return { kind: "template", templateId };
  if (params.get(BLANK_PARAM) === "1") return { kind: "blank" };
  return { kind: "start" };
}

/** The builder for an existing workflow. */
export const workflowEditPath = (workflowId: string): string => `${workflowPath(workflowId)}/edit`;

/** The builder's `?panel=` value that opens its History panel. */
export const HISTORY_PANEL_PARAM = "history";

/** The builder for an existing workflow, its History panel open. */
export const workflowHistoryPath = (workflowId: string): string =>
  `${workflowEditPath(workflowId)}?panel=${HISTORY_PANEL_PARAM}`;

/** The builder's `?from=` value for a draft opened from its chat tile (plan 50 R10). */
export const FROM_PARAM = "from";
export const FROM_CHAT = "chat";

/** A Workflow builder draft in the builder, opened from its chat tile: the "Draft from chat" banner leads back. */
export const workflowFromChatPath = (workflowId: string): string =>
  `${workflowEditPath(workflowId)}?${FROM_PARAM}=${FROM_CHAT}`;
