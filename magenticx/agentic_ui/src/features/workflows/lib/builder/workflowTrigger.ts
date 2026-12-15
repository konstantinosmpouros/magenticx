import type {
  Workflow,
  WorkflowAfterTriggerConfig,
  WorkflowExecution,
  WorkflowInputDef,
  WorkflowSpec,
  WorkflowTriggerOn,
} from "@/shared/lib/types";
import { wt, type WorkflowsKey } from "@/features/workflows/lib/i18n";
import type { ConfigProblem } from "./schemaForm";

/**
 * "After a workflow" (`trigger.workflow`, plan 50 R9) in the builder: its
 * config read with the engine's field names (`workflow_id`, `on`,
 * `enabled`), the check the engine adds to its schema (while it is on,
 * every required input needs a default — the same rule as a schedule), the
 * source workflows it can pick and the card's subtitle. Cycles, fan-out and
 * a source that is gone are the bridge's checks at Publish (422
 * `publish_invalid` → the issues pill). Pure: no React.
 */

export const WORKFLOW_TRIGGER_KIND = "trigger.workflow";

const ON_VALUES: readonly WorkflowTriggerOn[] = ["succeeded", "failed", "either"];

/** "When it …": the Workflow step's choice, in the engine's order. */
export const WORKFLOW_TRIGGER_ON_OPTIONS: ReadonlyArray<{ id: WorkflowTriggerOn; label: WorkflowsKey }> = [
  { id: "succeeded", label: "afterTrigger.on.succeeded" },
  { id: "failed", label: "afterTrigger.on.failed" },
  { id: "either", label: "afterTrigger.on.either" },
];

/** The card's line per outcome ("workflows" keys). */
const ON_SUBTITLE: Record<WorkflowTriggerOn, WorkflowsKey> = {
  succeeded: "afterTrigger.subtitle.succeeded",
  failed: "afterTrigger.subtitle.failed",
  either: "afterTrigger.subtitle.either",
};

/** A `trigger.workflow` config, read leniently (anything malformed as the editor's starting value). */
export function readWorkflowTriggerConfig(config: Record<string, unknown>): WorkflowAfterTriggerConfig {
  return {
    workflow_id: typeof config.workflow_id === "string" ? config.workflow_id : "",
    on: ON_VALUES.includes(config.on as WorkflowTriggerOn) ? (config.on as WorkflowTriggerOn) : "succeeded",
    enabled: config.enabled !== false,
  };
}

/**
 * The engine's rule beyond the schema: while the trigger is on, a run it
 * starts has no one to fill in a required input, so each needs a default.
 * Addressed like the engine's (`config.enabled`).
 */
export function workflowTriggerProblems(
  config: Record<string, unknown>,
  declared: readonly WorkflowInputDef[],
): ConfigProblem[] {
  if (config.enabled === false) return [];
  return declared
    .filter((input) => input.required && (input.default === undefined || input.default === null))
    .map((input) => ({
      field: "config.enabled",
      message: wt("afterTrigger.requiredInput", { name: input.name }),
    }));
}

/** The workflows a `trigger.workflow` of `selfId` can start after: the owner's others, by name. */
export function pickableWorkflows(workflows: readonly Workflow[], selfId: string | null): Workflow[] {
  return workflows
    .filter((workflow) => workflow.id && workflow.id !== selfId)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** The canvas card's line: on which outcome it starts, or "Off". */
export function workflowTriggerSubtitle(config: Record<string, unknown>): { text: string; paused: boolean } {
  const read = readWorkflowTriggerConfig(config);
  if (!read.enabled) return { text: wt("afterTrigger.off"), paused: true };
  return { text: wt(ON_SUBTITLE[read.on]), paused: false };
}

/** "After <source>": a run started by another workflow, named when the source is known. */
export const afterWorkflowLabel = (sourceName: string | null | undefined): string =>
  sourceName ? wt("afterTrigger.after", { name: sourceName }) : wt("afterTrigger.afterAny");

/** The source workflow a spec's "After a workflow" start names, or null. */
export function afterSourceIdOfSpec(spec: Pick<WorkflowSpec, "nodes"> | null | undefined): string | null {
  const node = spec?.nodes.find((entry) => entry.kind === WORKFLOW_TRIGGER_KIND);
  const id = node ? readWorkflowTriggerConfig(node.config).workflow_id : "";
  return id || null;
}

/** The workflow whose run started this one: its start step's `output.source.workflowId`, or null. */
export function afterSourceIdOfRun(executions: readonly WorkflowExecution[]): string | null {
  for (const execution of executions) {
    const output = execution.output;
    if (!output || typeof output !== "object" || Array.isArray(output)) continue;
    const source = (output as Record<string, unknown>).source;
    if (source && typeof source === "object" && !Array.isArray(source)) {
      const id = (source as Record<string, unknown>).workflowId;
      if (typeof id === "string" && id) return id;
    }
  }
  return null;
}
