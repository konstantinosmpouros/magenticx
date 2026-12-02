import type { AgentToolRow, ApprovalMode, BuiltinToolInfo, ToolCategory } from "@/shared/lib/types";
import type { ApprovalRow } from "./agentApprovals";
import { serverLabelOf } from "./agentTools";

/**
 * The per-tool "Ask first" gates (plan 39 A4), for the agent page's Approvals
 * tab and the builder's: one row shape for both, and what a row does under the
 * person's current approval mode — the same rule the agents service applies at
 * every call (``harness/tools/approval_policy.py``), so "Now:" never lies.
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

/** What a call of this tool does now. */
export type GateOutcome = "asks" | "runs" | "never";

/** The modes in which "Ask first" counts. */
export const GATED_MODES: readonly ApprovalMode[] = ["ask_changes", "ask_selected"];

const CHANGES: readonly ToolCategory[] = ["change", "destructive", "execute"];

/** Whether a call of ``row`` asks first under ``mode`` — the agents service's rule. */
export function gateOutcome(row: GateRow, mode: ApprovalMode): GateOutcome {
  if (row.category === "ux" || !row.gateable) return "never";
  if (mode === "always_ask") return "asks";
  // Plan 46: an untrusted server's tools still ask in Autopilot.
  if (mode === "autopilot") return row.untrusted ? "asks" : "runs";
  if (row.locked || row.category === "execute") return "asks";
  if (row.on) return "asks";
  if (mode === "ask_changes" && CHANGES.includes(row.category)) return "asks";
  return "runs";
}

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
    builtin: row.builtin,
    category: row.builtin ? (categoryOf.get(row.name) ?? "read") : "destructive",
    on: row.value,
    locked: row.locked,
    gateable: row.gateable,
  }));
}
