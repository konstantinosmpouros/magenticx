// ------------------------------------------------------
// Plugins (plan 39)
// ------------------------------------------------------
// The MCP server shapes are inferred from their Zod schemas (see `../schemas`)
// so the contract and the type cannot drift.
export type { McpServer, McpServerTool, McpServersResponse } from "../schemas";

/** The Plugins page's tabs, in order; `?tab=` in the URL. */
export type PluginsTab = "skills" | "mcp" | "connectors";

/** One tab of the Plugins page's tab row. */
export type PluginsTabItem = {
  id: PluginsTab;
  label: string;
  /** A small trailing pill, e.g. "Soon" on Connectors. */
  badge?: string;
};
