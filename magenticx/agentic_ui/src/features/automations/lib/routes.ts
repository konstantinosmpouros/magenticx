/**
 * The Automations section's URLs, in one place.
 *
 *   /automations                   the Automations page (its Schedules area)
 *   /automations?view=workflows    …its Workflows area (`?view=schedules` is the default)
 *   /automations?agent=<id>        …with the create form open on that agent ("Schedule it")
 *   /automations?template=<id>     …with the create form filled in from that template
 *   /schedules/<id>                a schedule before its first chat; then it opens that chat
 *   /tasks                         the old Schedules URL: redirects here, query kept
 *                                  (kept one release for bookmarks, then removed)
 *
 * Prefix-matched, so the later sub-routes (`/automations/:id`) count as the
 * same page for the shell.
 */
import type { AutomationsArea } from "@/shared/lib/types";

export const AUTOMATIONS_PATH = "/automations";
export const SCHEDULES_PATH = "/schedules";
/** The pre-Automations URL; only the redirect route uses it. */
export const LEGACY_TASKS_PATH = "/tasks";

/** The deep-link query parameters that open the create form. */
export const AGENT_PARAM = "agent";
export const TEMPLATE_PARAM = "template";

/** The query parameter naming the area shown: Schedules or Workflows. */
export const VIEW_PARAM = "view";

/** The area a `?view=` value names; anything else is the Schedules area. */
export const automationsAreaFromParam = (value: string | null): AutomationsArea =>
  value === "workflows" ? "workflows" : "schedules";

/** The Automations page on an area (the default area keeps the bare URL). */
export const automationsAreaPath = (area: AutomationsArea): string =>
  area === "schedules" ? AUTOMATIONS_PATH : `${AUTOMATIONS_PATH}?${VIEW_PARAM}=${area}`;

/** Whether a pathname is the Automations page or one of its sub-routes. */
export const isAutomationsPath = (pathname: string): boolean =>
  pathname === AUTOMATIONS_PATH || pathname.startsWith(`${AUTOMATIONS_PATH}/`);

/** A schedule's own page. */
export const schedulePath = (scheduleId: string): string => `${SCHEDULES_PATH}/${encodeURIComponent(scheduleId)}`;

/** Whether a pathname is a schedule's page. */
export const isSchedulePath = (pathname: string): boolean => pathname.startsWith(`${SCHEDULES_PATH}/`);

/** The schedule a pathname names. */
export const scheduleIdFromPath = (pathname: string): string | null =>
  isSchedulePath(pathname) ? decodeURIComponent(pathname.slice(SCHEDULES_PATH.length + 1).split("/")[0]) || null : null;

/** The Automations page with the create form open on an agent. */
export const automationsForAgentPath = (agentId: string): string =>
  `${AUTOMATIONS_PATH}?${AGENT_PARAM}=${encodeURIComponent(agentId)}`;
