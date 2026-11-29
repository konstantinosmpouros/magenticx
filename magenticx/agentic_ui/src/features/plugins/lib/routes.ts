import type { PluginsTab, SkillsSubView } from "@/shared/lib/types";

/**
 * The Plugins page's URL (plan 39), in one place.
 *
 *   /plugins                 your library: Skills (the default tab), your skills listed
 *   /plugins?view=catalogue  a Skills inner page: catalogue · create
 *   /plugins?tab=mcp         MCP servers you install for your agents
 *
 * The tab and the Skills inner page live in the URL, like an agent page's
 * `?section=`, so a link (an agent's "Install more servers in Plugins", an old
 * Settings tab id) opens the right one, a refresh keeps it, and the browser's
 * Back and Forward move between them.
 */

export const PLUGINS_PATH = "/plugins";

/** The query parameter that holds the open tab. */
export const TAB_PARAM = "tab";

/** The query parameter that holds the Skills tab's open inner page. */
export const VIEW_PARAM = "view";

/** Each Skills inner page's word in the URL ("global" reads as "catalogue"). */
const VIEW_SLUGS: Record<Exclude<SkillsSubView, "list">, string> = {
  global: "catalogue",
  create: "create",
};

/**
 * `?view=` read against the inner pages; missing or unknown is the list. The
 * old `?view=mine` and `?view=platform` pages are now parts of the list, so
 * they land there too.
 */
export const parseSkillsView = (raw: string | null): SkillsSubView =>
  (Object.entries(VIEW_SLUGS).find(([, slug]) => slug === raw)?.[0] as SkillsSubView | undefined) ??
  "list";

/** The URL word for an inner page (none for the list). */
export const skillsViewSlug = (view: SkillsSubView): string | null =>
  view === "list" ? null : VIEW_SLUGS[view];

/** The tabs, in order. The first is the default. */
export const PLUGINS_TABS = ["skills", "mcp"] as const satisfies readonly PluginsTab[];

/** Whether a pathname is the Plugins page (not merely starts with the word). */
export const isPluginsPath = (pathname: string): boolean =>
  pathname === PLUGINS_PATH || pathname.startsWith(`${PLUGINS_PATH}/`);

/** The page on one tab; the default tab keeps the bare path. */
export const pluginsPath = (tab?: PluginsTab | null): string =>
  tab && tab !== PLUGINS_TABS[0] ? `${PLUGINS_PATH}?${TAB_PARAM}=${tab}` : PLUGINS_PATH;

/** `?tab=` read against the tabs; missing or misspelt opens Skills. */
export const parsePluginsTab = (raw: string | null): PluginsTab =>
  raw && (PLUGINS_TABS as readonly string[]).includes(raw) ? (raw as PluginsTab) : PLUGINS_TABS[0];
