import type { AgentToolRow } from "@/shared/lib/types";

/**
 * Grouping, filtering and tallying for an agent's Tools list: whether the agent
 * may use each tool. ("Ask first" has its own table, ``approvalGates.ts``.)
 */

export type ToolGroup = {
  /** A builtin's family, or the MCP server's id (see `serverIdOf`). */
  id: string;
  /** What the heading shows: the family, or the server's name (see `serverLabelOf`). */
  label: string;
  /** True for prebuilt tools, which are never enable-configurable. */
  builtin: boolean;
  tools: AgentToolRow[];
  enabled: number;
  total: number;
};

export type ToolFilter = "all" | "on" | "off";

/** Whether the agent may use the tool. */
export const isToolOn = (row: AgentToolRow): boolean => row.enabled;

/**
 * Whether the user may not switch this row: a prebuilt tool is built by the
 * framework downstream of the tool list, so it can never be switched off — a
 * live switch for it would be a control that silently does nothing.
 */
export const isToolLocked = (row: AgentToolRow): boolean => row.kind === "builtin";

/** Case-insensitive match across the name and the description. */
export const matchesToolQuery = (row: AgentToolRow, query: string): boolean => {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return row.name.toLowerCase().includes(q) || row.description.toLowerCase().includes(q);
};

export const passesToolFilter = (row: AgentToolRow, filter: ToolFilter): boolean =>
  filter === "all" || (filter === "on") === isToolOn(row);

/**
 * The MCP server a row belongs to. A server you added in Plugins (plan 46)
 * carries its id in `serverId`, and its `group` is the display name — two of
 * your servers may share a name, so they are kept apart by id. A gateway
 * server's `group` is already its id.
 */
export const serverIdOf = (row: AgentToolRow): string => row.serverId || row.group;

/**
 * The server's name as shown: `group` (the bridge sends your server's display
 * name there). A server of yours with no display name comes with its id as the
 * group; a remote one's `r-` prefix is an internal marker, so it is dropped.
 */
export const serverLabelOf = (row: AgentToolRow): string =>
  row.serverId && row.group === row.serverId ? row.serverId.replace(/^r-/, "") : row.group;

/**
 * Group rows by source, prebuilt families first then MCP servers.
 *
 * Counts are computed over the tools that survived filtering, so a header
 * describes what is actually on screen. Empty groups are dropped: a server whose
 * every tool was filtered out is noise, not information.
 */
export const groupTools = (
  rows: AgentToolRow[],
  { query = "", filter = "all" as ToolFilter } = {},
): ToolGroup[] => {
  const buckets = new Map<string, AgentToolRow[]>();
  const builtinGroups = new Set<string>();
  const labels = new Map<string, string>();

  for (const row of rows) {
    if (!matchesToolQuery(row, query) || !passesToolFilter(row, filter)) continue;
    const builtin = row.kind === "builtin";
    const id = builtin ? row.group : serverIdOf(row);
    if (builtin) builtinGroups.add(id);
    if (!labels.has(id)) labels.set(id, builtin ? row.group : serverLabelOf(row));
    const bucket = buckets.get(id);
    if (bucket) bucket.push(row);
    else buckets.set(id, [row]);
  }

  const groups: ToolGroup[] = [];
  for (const [id, tools] of buckets) {
    tools.sort((a, b) => a.name.localeCompare(b.name));
    groups.push({
      id,
      label: labels.get(id) ?? id,
      builtin: builtinGroups.has(id),
      tools,
      enabled: tools.filter((row) => isToolOn(row)).length,
      total: tools.length,
    });
  }

  // Prebuilt families first — they are what the agent always has, and the thing
  // a reader orients on; gateway servers follow alphabetically.
  groups.sort((a, b) => {
    if (a.builtin !== b.builtin) return a.builtin ? -1 : 1;
    return a.label.localeCompare(b.label) || a.id.localeCompare(b.id);
  });
  return groups;
};

/** One entry of the Tools tab's source rail: an MCP server, or every built-in. */
export type ToolSource = {
  /** `BUILT_IN_SOURCE` for the built-ins, else the MCP server id (see `serverIdOf`). */
  id: string;
  label: string;
  builtin: boolean;
  rows: AgentToolRow[];
  enabled: number;
  total: number;
};

export const BUILT_IN_SOURCE = "__builtin__";

/**
 * The rail of the Tools tab: each MCP server (alphabetical), then one Built-in
 * entry holding every prebuilt family. Servers come first because they are what
 * this tab can switch; the built-ins are always on.
 */
export const toolSources = (rows: AgentToolRow[]): ToolSource[] => {
  const servers = new Map<string, AgentToolRow[]>();
  const builtins: AgentToolRow[] = [];
  const labels = new Map<string, string>();
  for (const row of rows) {
    if (row.kind === "builtin") builtins.push(row);
    else {
      const id = serverIdOf(row);
      servers.set(id, [...(servers.get(id) ?? []), row]);
      if (!labels.has(id)) labels.set(id, serverLabelOf(row));
    }
  }
  const entry = (id: string, label: string, builtin: boolean, list: AgentToolRow[]): ToolSource => ({
    id,
    label,
    builtin,
    rows: list,
    enabled: list.filter(isToolOn).length,
    total: list.length,
  });
  return [
    ...[...servers.entries()]
      .map(([id, list]) => entry(id, labels.get(id) ?? id, false, list))
      .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
    ...(builtins.length ? [entry(BUILT_IN_SOURCE, "Built-in", true, builtins)] : []),
  ];
};

/** Overall tally for the section header, over the unfiltered set. */
export const countEnabled = (rows: AgentToolRow[]): { enabled: number; total: number } => ({
  enabled: rows.filter((row) => isToolOn(row)).length,
  total: rows.length,
});
