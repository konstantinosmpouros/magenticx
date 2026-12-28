import type { PluginsKind, PluginsSection, SkillsSubView } from "@/shared/lib/types";

/**
 * The Plugins page's URL (plans 39, 51 and 58), in one place.
 *
 *   /plugins                   Connectors: yours on top, Browse under them
 *   /plugins?kind=skill        Skills, the same way
 *   /plugins?section=yours     a "See all": everything the user has on the tab,
 *                              or one Browse category (`popular`, `work`, …)
 *   /plugins?view=create       the skill builder ("Add → New skill")
 *   /plugins/mcp/:serverId     one connector's page (a catalogue id or `r-<slug>`)
 *   /plugins/skill/:skillId    one skill's page: yours by name, a catalogue
 *                              skill not added yet with `?source=<sourceId>`, a
 *                              built-in one with `?source=built-in`
 *
 * The search and the page of a long list live in the URL too (`q`, `page`; see
 * `browse.ts`). Older links keep working: the Installed tab and filter, the
 * MCP servers tab, and the bridge's sign-in returns
 * (`?tab=installed&reauth=done`) among them (`legacyRedirect`).
 */

export const PLUGINS_PATH = "/plugins";

/** The route of one connector's page, as React Router matches it. */
export const MCP_SERVER_ROUTE = `${PLUGINS_PATH}/mcp/:serverId`;

/** The route of one skill's page, as React Router matches it. */
export const SKILL_ROUTE = `${PLUGINS_PATH}/skill/:skillId`;

/** The query parameter naming a skill's source on its page, when it is not one of the user's. */
export const SOURCE_PARAM = "source";

/** The source of a skill that ships with the app. */
export const BUILT_IN_SOURCE = "built-in";

/** The query parameter that holds the list a "See all" opened. */
export const SECTION_PARAM = "section";

/** The query parameter that holds the skill builder (`create`). */
export const VIEW_PARAM = "view";

const CREATE_SLUG = "create";

/** Parameters of the filter and the tabs this page had before; only read, never written. */
const OLD_PARAMS = ["tab", "show", "need", "hide"] as const;

/** Whether a pathname is the Plugins page or one of its inner pages. */
export const isPluginsPath = (pathname: string): boolean =>
  pathname === PLUGINS_PATH || pathname.startsWith(`${PLUGINS_PATH}/`);

/** The page on a tab, and on one of its full lists when asked. */
export const pluginsPath = (kind: PluginsKind = "connector", section?: PluginsSection): string => {
  const params = new URLSearchParams();
  if (kind !== "connector") params.set("kind", kind);
  if (section) params.set(SECTION_PARAM, section);
  const query = params.toString();
  return query ? `${PLUGINS_PATH}?${query}` : PLUGINS_PATH;
};

/** One connector's page. */
export const mcpServerPath = (serverId: string): string =>
  `${PLUGINS_PATH}/mcp/${encodeURIComponent(serverId)}`;

/** One skill's page: yours by its name, or another by its source and id. */
export const skillPath = (skillId: string, sourceId?: string | null): string => {
  const path = `${PLUGINS_PATH}/skill/${encodeURIComponent(skillId)}`;
  return sourceId ? `${path}?${SOURCE_PARAM}=${encodeURIComponent(sourceId)}` : path;
};

/** `?view=` read: the skill builder, or none. */
export const parseSkillsView = (raw: string | null): SkillsSubView =>
  raw === CREATE_SLUG ? "create" : "list";

/** The URL word of the skill builder. */
export const SKILL_BUILDER_VIEW = CREATE_SLUG;

/**
 * Where an older link now lands, as the query to replace the current one
 * with; null when the query is already current. "Installed", as a tab or as a
 * filter, is the full list of what the user has; `?tab=skills` was the user's
 * skills; `?view=catalogue` the skills catalogue. The MCP servers tab is the
 * Connectors tab, which the bare URL opens.
 */
export const legacyRedirect = (params: URLSearchParams): URLSearchParams | null => {
  const tab = params.get("tab");
  const catalogue = params.get(VIEW_PARAM) === "catalogue";
  const kind = params.get("kind");
  const oldKind = kind === "mcp" || kind === "connector";
  if (!catalogue && !oldKind && !OLD_PARAMS.some((name) => params.has(name))) return null;
  const out = new URLSearchParams(params);
  for (const name of OLD_PARAMS) out.delete(name);
  if (oldKind) out.delete("kind");
  if (catalogue) out.delete(VIEW_PARAM);
  if (catalogue || tab === "skills") out.set("kind", "skill");
  if (params.get("show") === "installed" || tab === "installed" || tab === "mcp" || tab === "skills") {
    out.set(SECTION_PARAM, "yours");
  }
  return out;
};
