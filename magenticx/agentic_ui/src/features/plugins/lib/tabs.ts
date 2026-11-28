import type { PluginsTab, PluginsTabItem } from "@/shared/lib/types";

/** The Plugins page's tab row, in order (the ids are `PLUGINS_TABS`). */
export const PLUGINS_TAB_ITEMS: readonly PluginsTabItem[] = [
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP servers" },
  { id: "connectors", label: "Connectors", badge: "Soon" },
];

/** The DOM id of a tab, so the tab panel can name the tab that labels it. */
export const pluginsTabId = (tab: PluginsTab) => `plugins-tab-${tab}`;

/** The DOM id of the page's one tab panel. */
export const PLUGINS_PANEL_ID = "plugins-tabpanel";
