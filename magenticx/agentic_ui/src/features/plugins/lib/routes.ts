import type { PluginsKind, PluginsShow, SkillsSubView } from "@/shared/lib/types";

/**
 * The Plugins page's URL (plans 39 and 51), in one place.
 *
 *   /plugins                   the list: one kind at a time, filtered as last left
 *   /plugins?show=installed    only what the user installed, what needs them first
 *                              (`all`: everything, `new`: only what is not installed)
 *   /plugins?view=create       the skill builder ("+ New → Skill")
 *   /plugins/mcp/:serverId     one MCP server's page (a catalogue id or `r-<slug>`)
 *   /plugins/skill/:skillId    one skill's page: yours by name, or a catalogue
 *                              skill not added yet with `?source=<sourceId>`
 *
 * The kind tab, the open section, the search and the filter live in the URL
 * too (`kind`, `section`, `q`, `need`, `show`, `page`; see `browse.ts`). Links from when Browse and
 * Installed were tabs keep working, the bridge's sign-in returns
 * (`?tab=installed&reauth=done`) among them (`legacyRedirect`).
 */

export const PLUGINS_PATH = "/plugins";

/** The route of one MCP server's page, as React Router matches it. */
export const MCP_SERVER_ROUTE = `${PLUGINS_PATH}/mcp/:serverId`;

/** The route of one skill's page, as React Router matches it. */
export const SKILL_ROUTE = `${PLUGINS_PATH}/skill/:skillId`;

/** The query parameter naming a catalogue skill's source on its page. */
export const SOURCE_PARAM = "source";

/** The query parameter that holds what the filter shows. */
export const SHOW_PARAM = "show";

/** The parameter of the Browse / Installed tabs the filter replaced; only read, never written. */
const OLD_TAB_PARAM = "tab";

/** The parameter of the old "Hide added" choice; only read, never written. */
const OLD_HIDE_PARAM = "hide";

/** The query parameter that holds the skill builder (`create`). */
export const VIEW_PARAM = "view";

const CREATE_SLUG = "create";

/** Whether a pathname is the Plugins page or one of its inner pages. */
export const isPluginsPath = (pathname: string): boolean =>
  pathname === PLUGINS_PATH || pathname.startsWith(`${PLUGINS_PATH}/`);

/**
 * The page showing one part of one kind. A link that names what it shows says
 * so in the URL, `all` too, so the user's remembered filter does not change
 * what the link opens; the bare path keeps that filter.
 */
export const pluginsPath = (show?: PluginsShow | null, kind?: PluginsKind | null): string => {
  const params = new URLSearchParams();
  if (show) params.set(SHOW_PARAM, show);
  if (kind && kind !== "mcp") params.set("kind", kind);
  const query = params.toString();
  return query ? `${PLUGINS_PATH}?${query}` : PLUGINS_PATH;
};

/** One MCP server's page. */
export const mcpServerPath = (serverId: string): string =>
  `${PLUGINS_PATH}/mcp/${encodeURIComponent(serverId)}`;

/** One skill's page: yours by its name, or a catalogue skill by its source and id. */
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
 * with; null when the query is already current. `?tab=installed`, and
 * `?tab=mcp` and `?tab=skills` before it, are the Installed filter;
 * `?hide=1` was "Hide added"; `?view=catalogue` was the skills catalogue.
 */
export const legacyRedirect = (params: URLSearchParams): URLSearchParams | null => {
  const tab = params.get(OLD_TAB_PARAM);
  const catalogue = params.get(VIEW_PARAM) === "catalogue";
  const hide = params.has(OLD_HIDE_PARAM);
  if (tab === null && !hide && !catalogue) return null;
  const out = new URLSearchParams(params);
  out.delete(OLD_TAB_PARAM);
  out.delete(OLD_HIDE_PARAM);
  if (catalogue) {
    out.delete(VIEW_PARAM);
    out.set("kind", "skill");
    out.set(SHOW_PARAM, "all");
  } else if (tab === "installed" || tab === "mcp" || tab === "skills") {
    out.set(SHOW_PARAM, "installed");
  } else if (params.get(OLD_HIDE_PARAM) === "1") {
    out.set(SHOW_PARAM, "new");
  }
  return out;
};
