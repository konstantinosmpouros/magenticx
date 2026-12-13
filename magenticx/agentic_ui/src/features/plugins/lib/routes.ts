import type { PluginsKind, PluginsTab, SkillsSubView } from "@/shared/lib/types";

/**
 * The Plugins page's URL (plans 39 and 51), in one place.
 *
 *   /plugins                   Browse: the one catalogue (skills and MCP servers)
 *   /plugins?tab=installed     Installed: what the user added, what needs them first
 *   /plugins?view=create       the skill builder ("+ New → Skill")
 *   /plugins/mcp/:serverId     one MCP server's page (a catalogue id or `r-<slug>`)
 *   /plugins/skill/:skillId    one skill's page: yours by name, or a catalogue
 *                              skill not added yet with `?source=<sourceId>`
 *
 * The kind tab, the open section, the search and the filter live in the URL
 * too (`kind`, `section`, `q`, `need`, `hide`, `page`; see `browse.ts`). Links made before plan 51 keep working:
 * `?tab=mcp` and `?tab=skills` open Installed, `?view=catalogue` opens Browse
 * on skills (`legacyRedirect`).
 */

export const PLUGINS_PATH = "/plugins";

/** The route of one MCP server's page, as React Router matches it. */
export const MCP_SERVER_ROUTE = `${PLUGINS_PATH}/mcp/:serverId`;

/** The route of one skill's page, as React Router matches it. */
export const SKILL_ROUTE = `${PLUGINS_PATH}/skill/:skillId`;

/** The query parameter naming a catalogue skill's source on its page. */
export const SOURCE_PARAM = "source";

/** The query parameter that holds the open tab. */
export const TAB_PARAM = "tab";

/** The query parameter that holds the skill builder (`create`). */
export const VIEW_PARAM = "view";

const CREATE_SLUG = "create";

/** The tabs, in order. The first is the default and keeps the bare path. */
export const PLUGINS_TABS = ["browse", "installed"] as const satisfies readonly PluginsTab[];

/** Whether a pathname is the Plugins page or one of its inner pages. */
export const isPluginsPath = (pathname: string): boolean =>
  pathname === PLUGINS_PATH || pathname.startsWith(`${PLUGINS_PATH}/`);

/** The page on one tab and kind tab; Browse and MCP servers keep the bare path. */
export const pluginsPath = (tab?: PluginsTab | null, kind?: PluginsKind | null): string => {
  const params = new URLSearchParams();
  if (tab && tab !== PLUGINS_TABS[0]) params.set(TAB_PARAM, tab);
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

/** `?tab=` read against the tabs; missing or misspelt opens Browse. */
export const parsePluginsTab = (raw: string | null): PluginsTab =>
  raw && (PLUGINS_TABS as readonly string[]).includes(raw) ? (raw as PluginsTab) : PLUGINS_TABS[0];

/** `?view=` read: the skill builder, or none. */
export const parseSkillsView = (raw: string | null): SkillsSubView =>
  raw === CREATE_SLUG ? "create" : "list";

/** The URL word of the skill builder. */
export const SKILL_BUILDER_VIEW = CREATE_SLUG;

/**
 * Where a link made before plan 51 now lands, as the query to replace the
 * current one with; null when the query is already current. `?tab=mcp` and
 * `?tab=skills` were the two tabs (now Installed); `?view=catalogue` was the
 * skills catalogue (now Browse on skills).
 */
export const legacyRedirect = (params: URLSearchParams): URLSearchParams | null => {
  const tab = params.get(TAB_PARAM);
  const view = params.get(VIEW_PARAM);
  if (tab !== "mcp" && tab !== "skills" && view !== "catalogue") return null;
  const out = new URLSearchParams(params);
  if (view === "catalogue") {
    out.delete(VIEW_PARAM);
    out.delete(TAB_PARAM);
    out.set("kind", "skill");
    return out;
  }
  out.set(TAB_PARAM, "installed");
  return out;
};
