/**
 * The builder's MCP tool picks: which tools of the user's own MCP servers this
 * agent may use, chosen while building and saved after the agent itself.
 *
 * Why they are not part of the draft. MCP tool enablement is a per-(user,
 * agent) choice in `chat_db.user_agent_tool_prefs`, keyed by the agent's id —
 * it cannot be written before the agent exists. And the definition's `tools:`
 * must never hold the user's private servers' tools (`r-…` keys): a definition
 * can be shared or imported, and the bridge refuses one that names them. So
 * the picks live in builder state only (never in `draft.tools` or the YAML),
 * and once Create / Commit has stored the agent, the builder switches the
 * changed ones on or off with `setAgentToolsEnabled` (see BuilderWorkspace).
 *
 * Each tool has three values, like an approval (`agentApprovals.ts`):
 * - its **baseline**: on a saved agent its current row's `enabled`; on a new
 *   one off (every MCP tool starts off on every agent);
 * - its **pick**: what the user switched here, if anything;
 * - its **value**: the pick, else the baseline.
 * A save sends only the tools whose value differs from the baseline.
 */
import type { AgentToolRow, McpServer, McpServerTool } from "@/shared/lib/types";
import { serverStatus, type McpServerStatus } from "@/shared/lib/mcpStatus";

/** What the user switched in the builder's Tools tab, by tool key. */
export type McpPicks = Readonly<Record<string, boolean>>;

/** An MCP tool's key in the agent's tool rows and prefs: `server_id/tool_name`. */
export const mcpToolKey = (serverId: string, toolName: string): string => `${serverId}/${toolName}`;

/** The saved agent's MCP tools that are on now (empty for a new agent). */
export function enabledBaseline(liveRows: AgentToolRow[] | null): Map<string, boolean> {
  const baseline = new Map<string, boolean>();
  for (const row of liveRows ?? []) {
    if (row.kind !== "builtin") baseline.set(row.key, row.enabled);
  }
  return baseline;
}

/** Whether a tool is on for the agent: the user's pick, else the baseline, else off. */
export const isMcpToolOn = (key: string, picks: McpPicks, baseline: ReadonlyMap<string, boolean>): boolean =>
  picks[key] ?? baseline.get(key) ?? false;

/**
 * What a save sends: the tools to switch on and the ones to switch off — every
 * pick that differs from the baseline. Two lists because the bridge's batch
 * call takes one `enabled` value for all its keys.
 */
export function toolEnableChanges(
  picks: McpPicks,
  baseline: ReadonlyMap<string, boolean>,
): { on: string[]; off: string[] } {
  const on: string[] = [];
  const off: string[] = [];
  for (const [key, value] of Object.entries(picks)) {
    if (value === (baseline.get(key) ?? false)) continue;
    (value ? on : off).push(key);
  }
  return { on: on.sort(), off: off.sort() };
}

/**
 * Why a server's tools can't be switched here, or null when they can: it is
 * off in Plugins, it needs a sign-in or a key, or it can't be reached. The
 * status word comes from the shared rule (`serverStatus`), so it reads as it
 * does in Plugins; the action names where it is fixed. Both actions open
 * Plugins → MCP servers, where Connect and the key live.
 */
export type McpServerBlock = { status: McpServerStatus; label: string; action: "connect" | "plugins" };

export function serverBlock(server: McpServer): McpServerBlock | null {
  const status = serverStatus(server);
  if (!server.enabled) return { status, label: "Off in Plugins", action: "plugins" };
  if (server.oauth?.state === "connect_needed" || server.oauth?.state === "reconnect_needed") {
    return { status, label: status.label, action: "connect" };
  }
  if (server.secret?.state === "missing") return { status, label: status.label, action: "plugins" };
  if (server.health === "unreachable" || server.health === "blocked" || server.health === "auth_required") {
    return { status, label: status.label, action: "plugins" };
  }
  return null;
}

/** One of the user's servers with its tools' keys and how many are on. */
export type McpServerPicks = {
  server: McpServer;
  tools: Array<{ key: string; tool: McpServerTool; on: boolean }>;
  on: number;
};

/** Each server's tools with their state, servers in the user's order, tools by name. */
export function serverPicks(
  servers: McpServer[],
  picks: McpPicks,
  baseline: ReadonlyMap<string, boolean>,
): McpServerPicks[] {
  return servers.map((server) => {
    const tools = [...server.tools]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((tool) => {
        const key = mcpToolKey(server.id, tool.name);
        return { key, tool, on: isMcpToolOn(key, picks, baseline) };
      });
    return { server, tools, on: tools.filter((entry) => entry.on).length };
  });
}

/**
 * The tools switched on, in the shape the Approvals rows take: they are the
 * agent's tools too, so each gets its "Ask first" switch there.
 */
export type PickedMcpTool = {
  key: string;
  name: string;
  description: string;
  serverId: string;
  serverName: string;
  /** False while the server is not marked Trusted: its tools always ask. */
  trusted: boolean;
};

export const pickedMcpTools = (entries: McpServerPicks[]): PickedMcpTool[] =>
  entries.flatMap(({ server, tools }) =>
    tools
      .filter((entry) => entry.on)
      .map((entry) => ({
        key: entry.key,
        name: entry.tool.name,
        description: entry.tool.description,
        serverId: server.id,
        serverName: server.name,
        trusted: server.trusted,
      })),
  );

/** The Tools tab's "Show" filter. */
export type McpToolShow = "all" | "on" | "off";

/** The Tools tab's search and filter: Show, and the servers to keep (empty = every server). */
export type McpToolFilter = { query: string; show: McpToolShow; servers: ReadonlySet<string> };

/** A server card as the filter leaves it: its tools on show, and whether it opens by itself. */
export type VisibleServer = McpServerPicks & {
  visible: McpServerPicks["tools"];
  /** A search or a Show filter is on: the card opens to what matched. */
  narrowed: boolean;
};

/** Case-insensitive match on a tool's name or description. */
export const toolMatches = (tool: McpServerTool, query: string): boolean => {
  const q = query.trim().toLowerCase();
  return !q || tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q);
};

/**
 * The server cards a search and filter keep. With neither, every server (the
 * picked ones) with all its tools; with a search or Show set, only servers that
 * still have a tool to show, each narrowed to those tools.
 */
export function visibleServers(entries: McpServerPicks[], filter: McpToolFilter): VisibleServer[] {
  const narrowed = Boolean(filter.query.trim()) || filter.show !== "all";
  return entries
    .filter((entry) => !filter.servers.size || filter.servers.has(entry.server.id))
    .map((entry) => ({
      ...entry,
      narrowed,
      visible: entry.tools.filter(
        (item) =>
          toolMatches(item.tool, filter.query) &&
          (filter.show === "all" || (filter.show === "on") === item.on),
      ),
    }))
    .filter((entry) => !narrowed || entry.visible.length > 0);
}
