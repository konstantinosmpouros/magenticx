import type { PluginsTab, PluginsTabItem } from "@/shared/lib/types";

/**
 * The Plugins page's tab row, in order (the ids are `PLUGINS_TABS`). A label
 * is a "plugins" key (`tabs.<id>`), resolved at render.
 */
export const PLUGINS_TAB_ITEMS: readonly PluginsTabItem[] = [
  { id: "browse", label: "tabs.browse" },
  { id: "installed", label: "tabs.installed" },
];

/** The DOM id of a tab, so the tab panel can name the tab that labels it. */
export const pluginsTabId = (tab: PluginsTab) => `plugins-tab-${tab}`;

/** The DOM id of the page's one tab panel. */
export const PLUGINS_PANEL_ID = "plugins-tabpanel";
