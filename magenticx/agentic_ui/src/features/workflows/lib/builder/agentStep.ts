import type { Agent, ApprovalMode, WorkflowSpec } from "@/shared/lib/types";
import { APPROVAL_MODES, DEFAULT_APPROVAL_MODE } from "@/shared/lib/consts/approvalModes";

import { wt, type WorkflowsKey } from "@/features/workflows/lib/i18n";

/**
 * The agent step (`agent`, plan 50 R9) in the builder: the agents its picker
 * offers and how they are grouped, and its approval mode read with the
 * engine's default. Pure: no React.
 */

export const AGENT_KIND = "agent";
const APPROVAL_KIND = "approval";

/** A picker group; `label` is a "workflows" key, resolved with `t()` at render. */
export type AgentGroup = { id: "custom" | "platform"; label: WorkflowsKey; agents: Agent[] };

/** The picker's groups: the user's own agents first, then the platform's; inactive agents are left out. */
export function agentGroups(agents: readonly Agent[]): AgentGroup[] {
  const active = agents.filter((agent) => agent.isActive !== false && agent.id);
  const byName = (a: Agent, b: Agent) => a.name.localeCompare(b.name);
  return [
    { id: "custom" as const, label: "agents.groupCustom" as const, agents: active.filter((agent) => agent.kind === "custom").sort(byName) },
    { id: "platform" as const, label: "agents.groupPlatform" as const, agents: active.filter((agent) => agent.kind !== "custom").sort(byName) },
  ].filter((group) => group.agents.length > 0);
}

/** Whose agent it is, in words (in the language on screen). */
export const agentKindLabel = (agent: Pick<Agent, "kind">): string =>
  wt(agent.kind === "custom" ? "agents.kindCustom" : "agents.kindPlatform");

/** The step's approval mode as stored, or the engine's default (`ask_changes`). */
export const readApprovalMode = (value: unknown): ApprovalMode =>
  APPROVAL_MODES.includes(value as ApprovalMode) ? (value as ApprovalMode) : DEFAULT_APPROVAL_MODE;

/**
 * Modes that let the agent change things without asking: with no Approval
 * step before it, nobody sees those calls first (Publish warns too).
 */
export const approvalModeRunsUnasked = (mode: ApprovalMode): boolean =>
  mode === "ask_selected" || mode === "autopilot";

/** Whether an Approval step comes before `nodeId` on some path into it (the edges walked backwards). */
export function hasUpstreamApproval(spec: Pick<WorkflowSpec, "nodes" | "edges">, nodeId: string): boolean {
  const kindOf = new Map(spec.nodes.map((node) => [node.id, node.kind]));
  const seen = new Set<string>([nodeId]);
  const queue = [nodeId];
  while (queue.length) {
    const id = queue.shift() as string;
    for (const edge of spec.edges) {
      if (edge.target !== id || seen.has(edge.source)) continue;
      if (kindOf.get(edge.source) === APPROVAL_KIND) return true;
      seen.add(edge.source);
      queue.push(edge.source);
    }
  }
  return false;
}
