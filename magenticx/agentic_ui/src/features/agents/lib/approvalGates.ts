import type { AgentToolRow, BuiltinToolInfo, ToolCategory } from "@/shared/lib/types";
import type { ApprovalRow } from "./agentApprovals";
import { serverLabelOf } from "./agentTools";

/**
 * The per-tool "Ask first" gates (plan 39 A4) — the "selected tools" of the
 * "Ask for selected tools" mode, the only mode they count in (the agents
 * service's ``harness/tools/approval_policy.py``) — for the agent page's
 * Approvals tab and the builder's: one row shape for both.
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
  /**
   * Held on whatever is set: `execute` (asks in every mode but Autopilot), or a
   * tool of a server you have not marked Trusted (asks in every mode).
   */
  locked: boolean;
  /** Why it is locked, when the bridge says: "Asks: server not trusted". */
  reason?: string;
  /** A tool of a server you have not marked Trusted: it asks even in Autopilot. */
  untrusted?: boolean;
  /** False for a UX tool: it never asks, so there is no switch. */
  gateable: boolean;
};

/** The agent page's rows: every tool the agent has on (a tool that is off never runs). */
export function gateRowsFromTools(rows: AgentToolRow[]): GateRow[] {
  return rows
    .filter((row) => row.enabled && row.available)
    .map((row): GateRow => {
      // A locked gate is held either on — `execute`, or a tool of an untrusted
      // server (plan 46: `destructive`, approval on) — or off: a UX helper,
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
        ...(heldOn && row.approvalReason ? { reason: row.approvalReason } : {}),
        ...(row.trusted === false ? { untrusted: true } : {}),
        gateable: row.category !== "ux" && !(row.approvalLocked && !heldOn),
      };
    });
}

/** The builder's rows, from its own model (default / baseline / value). */
export function gateRowsFromApprovals(rows: ApprovalRow[], builtins: BuiltinToolInfo[]): GateRow[] {
  const categoryOf = new Map(builtins.map((tool) => [tool.name, tool.category]));
  return rows.map((row) => ({
    key: row.key,
    name: row.name,
    description: row.description,
    group: row.group,
    ...(row.serverId ? { serverId: row.serverId } : {}),
    builtin: row.builtin,
    category: row.builtin ? (categoryOf.get(row.name) ?? "read") : "destructive",
    on: row.value,
    locked: row.locked,
    ...(row.untrusted ? { untrusted: true } : {}),
    gateable: row.gateable,
  }));
}
