/**
 * One shape for the builder's two tool lists — Tools (may the agent use it?)
 * and Approvals (does it ask first?) — so both tabs render the same cards,
 * rows, search and filter (`components/builder/inspector/ToolGroupList.tsx`).
 * Each list maps its own model onto it: the builder's Tools from the user's
 * MCP servers and the picks (`builderMcpTools.ts`), its Approvals from
 * `approvalRows`; the agent page's Tools from its live tool rows, its
 * Approvals from `gateRowsFromTools`. The agent page draws the same cards.
 */
import { isConnector } from "@/shared/lib/connectors";
import type { AgentToolRow, McpServer } from "@/shared/lib/types";
import { serverHost } from "@/shared/lib/mcpStatus";
import type { ApprovalRow } from "./agentApprovals";
import type { GateRow } from "./approvalGates";
import { serverIdOf, serverLabelOf } from "./agentTools";
import { serverBlock, type McpServerBlock, type McpServerPicks } from "./builderMcpTools";
import { agentsT, type AgentsT } from "./i18n";

/** One tool in a card: its switch's state, and whether the user may move it. */
export type ToolGroupRow = {
  key: string;
  name: string;
  description: string;
  on: boolean;
  /** Held where it is whatever anyone chooses: the switch shows greyed. */
  locked: boolean;
  /** Why it is held, leading its line ("Always asks", "Never asks"). */
  lockLabel?: string;
};

/** One card: an MCP server (logo, host, status) or the built-ins. */
export type ToolGroup = {
  /** The server id, or `BUILT_IN_GROUP`. */
  id: string;
  name: string;
  /** The server, for its logo and status dot; null for the built-ins. */
  server: McpServer | null;
  host: string | null;
  /** Replaces "host · N of M" under the name (the built-ins' fixed line). */
  subtitle?: string;
  /** The server can't be used now: its status word and a link to Plugins instead of the count. */
  block: McpServerBlock | null;
  rows: ToolGroupRow[];
};

export const BUILT_IN_GROUP = "__builtin__";

/** A card's busy marker on the agent page while its whole-card switch saves (`useAgentTools`). */
export const sourceBusyKey = (id: string) => `source:${id}`;

/** The filter's "Show": every tool, the ones switched on, or the ones off. */
export type ToolShow = "all" | "on" | "off";

/** A card as a search and filter leave it: the rows on show, and whether it opens by itself. */
export type VisibleGroup = ToolGroup & {
  visible: ToolGroupRow[];
  /** A search or Show filter is on: the card opens to what matched, every match listed. */
  narrowed: boolean;
};

/** Case-insensitive match on a tool's name or description. */
export const rowMatches = (row: ToolGroupRow, query: string): boolean => {
  const q = query.trim().toLowerCase();
  return !q || row.name.toLowerCase().includes(q) || row.description.toLowerCase().includes(q);
};

/**
 * The cards a search and filter keep. With neither, every kept card with all
 * its rows; with a search or Show set, only the cards that still have a row to
 * show, each narrowed to those rows. `picked` keeps chosen cards (empty = all).
 */
export function visibleGroups(
  groups: ToolGroup[],
  filter: { query: string; show: ToolShow; picked: ReadonlySet<string> },
): VisibleGroup[] {
  const narrowed = Boolean(filter.query.trim()) || filter.show !== "all";
  return groups
    .filter((group) => !filter.picked.size || filter.picked.has(group.id))
    .map((group) => ({
      ...group,
      narrowed,
      visible: group.rows.filter(
        (row) => rowMatches(row, filter.query) && (filter.show === "all" || (filter.show === "on") === row.on),
      ),
    }))
    .filter((group) => !narrowed || group.visible.length > 0);
}

/** The Tools tab's cards: each of the user's servers, its tools switched on or off for this agent. */
export const toolsTabGroups = (entries: McpServerPicks[], t: AgentsT = agentsT()): ToolGroup[] =>
  entries.map(({ server, tools }) => ({
    id: server.id,
    name: server.name,
    server,
    host: serverHost(server.url),
    block: serverBlock(server, t),
    rows: tools.map((item) => ({
      key: item.key,
      name: item.tool.name,
      description: item.tool.description,
      on: item.on,
      locked: false,
    })),
  }));

/** One "ask first" row from either model, with the card it belongs to. */
type AskRow = ToolGroupRow & { builtin: boolean; sourceId: string; sourceName: string };

/** A row's switch: `execute` always asks (held on), a tool that is itself a question never does (held off). */
const askRow = (
  base: { key: string; name: string; description: string; on: boolean; builtin: boolean; sourceId: string; sourceName: string },
  locked: boolean,
  gateable: boolean,
  t: AgentsT,
): AskRow => ({
  ...base,
  locked: locked || !gateable,
  ...(locked
    ? { lockLabel: t("approvals.alwaysAsks") }
    : !gateable
      ? { lockLabel: t("approvals.neverAsks") }
      : {}),
});

/**
 * The Approvals cards: one per MCP server, in the order the rows come, then
 * the built-ins as their own card. Every MCP tool has an ordinary switch:
 * whether its server is marked Trusted plays no part.
 */
function askGroups(
  rows: AskRow[],
  servers: McpServer[],
  t: AgentsT,
): { servers: ToolGroup[]; builtin: ToolGroup | null } {
  const byId = new Map(servers.map((server) => [server.id, server]));
  const mcp = new Map<string, ToolGroup>();
  const builtinRows: ToolGroupRow[] = [];
  for (const { builtin, sourceId, sourceName, ...row } of rows) {
    if (builtin) {
      builtinRows.push(row);
      continue;
    }
    let group = mcp.get(sourceId);
    if (!group) {
      const server = byId.get(sourceId) ?? null;
      group = {
        id: sourceId,
        name: server?.name ?? sourceName,
        server,
        host: server ? serverHost(server.url) : null,
        block: null,
        rows: [],
      };
      mcp.set(sourceId, group);
    }
    group.rows.push(row);
  }
  return {
    servers: [...mcp.values()],
    builtin: builtinRows.length
      ? {
          id: BUILT_IN_GROUP,
          name: t("tools.builtins.title", { count: builtinRows.length }),
          server: null,
          host: null,
          subtitle: t("tools.builtins.subtitle"),
          block: null,
          rows: builtinRows,
        }
      : null,
  };
}

/** The builder's Approvals cards: the MCP servers the agent uses (picked in Tools, or declared), then the built-ins. */
export const approvalsTabGroups = (rows: ApprovalRow[], servers: McpServer[], t: AgentsT = agentsT()) =>
  askGroups(
    rows.map((row) =>
      askRow(
        {
          key: row.key,
          name: row.name,
          description: row.description,
          on: row.value,
          builtin: row.builtin,
          sourceId: row.serverId ?? row.group,
          sourceName: row.group,
        },
        row.locked,
        row.gateable,
        t,
      ),
    ),
    servers,
    t,
  );

/** The agent page's Approvals cards, from its gate rows (the tools it has on). */
export const gateTabGroups = (rows: GateRow[], servers: McpServer[], t: AgentsT = agentsT()) =>
  askGroups(
    rows.map((row) =>
      askRow(
        {
          key: row.key,
          name: row.name,
          description: row.description,
          on: row.on,
          builtin: row.builtin,
          sourceId: row.serverId ?? row.group,
          sourceName: row.group,
        },
        row.locked,
        row.gateable,
        t,
      ),
    ),
    servers,
    t,
  );

/** Whether a card is a connector's: an account the user signed in to, not a server they added (plan 53). */
export const isConnectorGroup = (group: ToolGroup): boolean => Boolean(group.server && isConnector(group.server));

/**
 * The agent page's Tools cards: every MCP server the user has, in their
 * order, each with this agent's rows for it (a server the live rows don't
 * cover yet — one that is off, say — lists its own tools, off); then any server
 * only the agent's definition names. A row the agent can't use now says why.
 */
export function agentToolGroups(
  rows: AgentToolRow[],
  servers: McpServer[],
  t: AgentsT = agentsT(),
): ToolGroup[] {
  const bySource = new Map<string, AgentToolRow[]>();
  for (const row of rows) {
    if (row.kind === "builtin") continue;
    const id = serverIdOf(row);
    bySource.set(id, [...(bySource.get(id) ?? []), row]);
  }
  const toRow = (row: AgentToolRow): ToolGroupRow => ({
    key: row.key,
    name: row.name,
    description: row.description,
    on: row.enabled,
    locked: !row.available,
    ...(row.available ? {} : { lockLabel: row.unavailableReason || t("tools.unavailable") }),
  });
  const byName = (a: ToolGroupRow, b: ToolGroupRow) => a.name.localeCompare(b.name);
  const own = servers.map((server): ToolGroup => {
    const live = bySource.get(server.id);
    bySource.delete(server.id);
    return {
      id: server.id,
      name: server.name,
      server,
      host: serverHost(server.url),
      block: serverBlock(server, t),
      rows: live
        ? live.map(toRow).sort(byName)
        : server.tools
            .map((tool) => ({ key: `${server.id}/${tool.name}`, name: tool.name, description: tool.description, on: false, locked: false }))
            .sort(byName),
    };
  });
  const declared = [...bySource.entries()].map(([id, list]): ToolGroup => {
    const on = list.filter((row) => row.enabled).length;
    // Plan 39, Q6: a server the definition names loads whether or not it is in your Plugins.
    const notInstalled = list.some((row) => row.serverInstalled === false);
    return {
      id,
      name: serverLabelOf(list[0]),
      server: null,
      host: null,
      subtitle: notInstalled
        ? t("tools.declaredNotInstalled", { on, total: list.length })
        : t("tools.card.countOn", { on, total: list.length }),
      block: null,
      rows: list.map(toRow).sort(byName),
    };
  });
  return [...own, ...declared];
}
