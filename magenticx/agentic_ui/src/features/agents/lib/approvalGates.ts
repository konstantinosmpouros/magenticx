import type { AgentToolRow, ToolCategory } from "@/shared/lib/types";
import { serverLabelOf } from "./agentTools";

/**
 * The per-tool "Ask first" gates (plan 39 A4) — the "selected tools" of the
 * "Ask for selected tools" mode, the only mode they count in (the agents
 * service's ``harness/tools/approval_policy.py``) — for the agent page's
 * Approvals tab (the builder draws its own from `approvalRows`, see toolGroups.ts).
 */

export type GateRow = {
  /** The gate's key: a built-in's name, an MCP tool's `server/tool`. */
  key: string;
  name: string;
  description: string;
  /** A built-in's family, or the MCP server's name. */
  group: string;
  /**
   * The server's id when it is not `group`: a server you added in Plugins,
   * whose `group` is its display name. Keys its source, so two of your servers
   * with one name stay apart.
   */
  serverId?: string;
  builtin: boolean;
  category: ToolCategory;
  /** "Ask first" is on. */
  on: boolean;
  /** Held on whatever is set: `execute`, which asks in every mode but Autopilot. */
  locked: boolean;
  /** False for a UX tool: it never asks, so there is no switch. */
  gateable: boolean;
};

/** The agent page's rows: every tool the agent has on (a tool that is off never runs). */
export function gateRowsFromTools(rows: AgentToolRow[]): GateRow[] {
  return rows
    .filter((row) => row.enabled && row.available)
    .map((row): GateRow => {
      // A locked gate is held either on — `execute` — or off: a UX helper,
      // which never asks and so gets no switch.
      const heldOn =
        row.approvalLocked && row.category !== "ux" && (row.approval || row.category === "execute");
      const mcp = row.kind !== "builtin";
      return {
        key: row.key,
        name: row.name,
        description: row.description,
        group: mcp ? serverLabelOf(row) : row.group,
        ...(mcp && row.serverId ? { serverId: row.serverId } : {}),
        builtin: !mcp,
        category: row.category,
        on: row.approval,
        locked: heldOn,
        gateable: row.category !== "ux" && !(row.approvalLocked && !heldOn),
      };
    });
}
