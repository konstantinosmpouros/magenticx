import type { AgentToolRow } from "@/shared/lib/types";

/**
 * Which MCP server an agent's tool row belongs to, and the server's name as
 * shown — for the agent page's tool cards (`toolGroups.ts`) and its Approvals
 * gates (`approvalGates.ts`).
 */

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
