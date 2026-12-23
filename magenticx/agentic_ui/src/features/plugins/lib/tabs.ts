import type { PluginsKind } from "@/shared/lib/types";

/** The DOM id of a kind tab, so the tab panel can name the tab that labels it. */
export const kindTabId = (kind: PluginsKind) => `plugins-tab-${kind}`;

/** The DOM id of the page's one tab panel. */
export const PLUGINS_PANEL_ID = "plugins-tabpanel";
