/**
 * The step editor's wizard (plan 50 §3.3): which steps a kind's editor has,
 * which of them holds each config field, and which step an issue belongs to
 * (the stepper's red dots, an issue picked in the issues pill). Also the
 * workflow settings wizard's steps, and the order the editor's ‹ › walk the
 * workflow's steps in.
 *
 * Default: Setup → When it runs (the run settings, plan 50 R6) → Test →
 * Output & input. A trigger: Starts →
 * Schedule (a schedule trigger) or Workflow (after a workflow, plan 50 R9)
 * → Test. An End step: Setup → Test.
 */
import type {
  SettingsWizardStepId,
  StepWizardStepId,
  WizardStepDef,
  WorkflowBuilderIssue,
  WorkflowFormField,
  WorkflowSpec,
} from "@/shared/lib/types";
import { wt, type WorkflowsKey } from "@/features/workflows/lib/i18n";
import { END_KIND } from "./graph";
import { SCHEDULE_TRIGGER_KIND } from "./schedule";
import { WORKFLOW_TRIGGER_KIND } from "./workflowTrigger";

/** A wizard step whose name is a "workflows" key, resolved when the steps are asked for. */
type StepKeyDef<Id extends string> = { id: Id; label: WorkflowsKey };

const SETUP: StepKeyDef<StepWizardStepId> = { id: "setup", label: "wizard.step.setup" };
const RUNS: StepKeyDef<StepWizardStepId> = { id: "runs", label: "wizard.step.runs" };
const TEST: StepKeyDef<StepWizardStepId> = { id: "test", label: "wizard.step.test" };
const DATA: StepKeyDef<StepWizardStepId> = { id: "data", label: "wizard.step.data" };
const STARTS: StepKeyDef<StepWizardStepId> = { id: "starts", label: "wizard.step.starts" };
const SCHEDULE: StepKeyDef<StepWizardStepId> = { id: "schedule", label: "wizard.step.schedule" };
const WORKFLOW: StepKeyDef<StepWizardStepId> = { id: "workflow", label: "wizard.step.workflow" };

const resolved = <Id extends string>(steps: ReadonlyArray<StepKeyDef<Id>>): WizardStepDef<Id>[] =>
  steps.map((step) => ({ id: step.id, label: wt(step.label) }));

/**
 * Config keys on "Output & input": what the step answers with (text or JSON,
 * its shape, its length) and what it is handed (earlier steps' data, its
 * conversation).
 */
const DATA_KEYS: ReadonlySet<string> = new Set([
  "output",
  "json_schema",
  "max_output_tokens",
  "context",
  "memory",
  "thread",
]);

const isTrigger = (kind: string) => kind.startsWith("trigger.");

/** A trigger's own step after Starts (its config), if it has one: a schedule's Schedule, an after-a-workflow's Workflow. */
function triggerDetail(kind: string): StepKeyDef<StepWizardStepId> | null {
  if (kind === SCHEDULE_TRIGGER_KIND) return SCHEDULE;
  if (kind === WORKFLOW_TRIGGER_KIND) return WORKFLOW;
  return null;
}

/** The editor's steps for a node of `kind`, in order, named in the language on screen. */
export function stepWizardSteps(kind: string): WizardStepDef<StepWizardStepId>[] {
  if (isTrigger(kind)) {
    const detail = triggerDetail(kind);
    return resolved(detail ? [STARTS, detail, TEST] : [STARTS, TEST]);
  }
  if (kind === END_KIND) return resolved([SETUP, TEST]);
  return resolved([SETUP, RUNS, TEST, DATA]);
}

/** The step that holds config field `key` of a `kind` node (`""`: the node itself — its name, its edges). */
export function wizardStepOfKey(kind: string, key: string): StepWizardStepId {
  if (isTrigger(kind)) {
    const detail = triggerDetail(kind);
    return detail && key ? detail.id : "starts";
  }
  if (kind === END_KIND) return "setup";
  if (DATA_KEYS.has(key)) return "data";
  return "setup";
}

/**
 * The step an issue on a `kind` node belongs to: a `config.<key>…` issue the
 * step of its key; a `settings.…` one (retry, on error, timeout, off — plan 50
 * R6) "When it runs" where the kind has it; a schedule's whole-config issue
 * its Schedule step; anything else (label, id, edges) the first step.
 */
export function wizardStepOfIssue(kind: string, field: string): StepWizardStepId {
  if ((field === "settings" || field.startsWith("settings.")) && stepWizardSteps(kind).some((step) => step.id === "runs")) {
    return "runs";
  }
  const match = /^config\.([^.[\]]+)/.exec(field);
  if (match) return wizardStepOfKey(kind, match[1]);
  if (field === "config") {
    const detail = isTrigger(kind) ? triggerDetail(kind) : null;
    if (detail) return detail.id;
  }
  return wizardStepOfKey(kind, "");
}

/** The steps of a `kind` node with at least one of `issues` (the stepper's red dots). */
export function stepsWithIssues(kind: string, issues: readonly WorkflowBuilderIssue[]): Set<StepWizardStepId> {
  return new Set(issues.map((issue) => wizardStepOfIssue(kind, issue.field)));
}

/** The fields of a `kind` node that step `step` shows, in the kind's own order. */
export function fieldsOfStep(
  kind: string,
  step: StepWizardStepId,
  fields: readonly WorkflowFormField[],
): WorkflowFormField[] {
  return fields.filter((field) => wizardStepOfKey(kind, field.key) === step);
}

/** The step to open at: `start` when the kind has it, else the first. */
export function stepIndexOf(kind: string, start: StepWizardStepId | null): number {
  if (!start) return 0;
  return Math.max(0, stepWizardSteps(kind).findIndex((step) => step.id === start));
}

// ---------- Workflow settings ----------

/** The settings wizard: General → Notifications → Inputs → Variables (`label`: a "workflows" key). */
export const SETTINGS_WIZARD_STEPS: ReadonlyArray<StepKeyDef<SettingsWizardStepId>> = [
  { id: "general", label: "wizard.settings.general" },
  { id: "notify", label: "wizard.settings.notify" },
  { id: "inputs", label: "wizard.settings.inputs" },
  { id: "vars", label: "wizard.settings.vars" },
];

/** The settings step a workflow-level issue belongs to: an input's on Inputs, the rest on General. */
export const settingsStepOfIssue = (field: string): SettingsWizardStepId =>
  field === "inputs" || field.startsWith("inputs[") || field.startsWith("inputs.") ? "inputs" : "general";

// ---------- Walking the workflow (‹ ›) ----------

/**
 * The workflow's steps in the order a run meets them: breadth first from the
 * steps nothing leads into (the trigger first), each step's branches in the
 * order they were drawn; steps no path reaches follow, left to right, top to
 * bottom.
 */
export function workflowOrder(spec: Pick<WorkflowSpec, "nodes" | "edges">): string[] {
  const ids = new Set(spec.nodes.map((node) => node.id));
  const incoming = new Set(spec.edges.filter((edge) => ids.has(edge.source)).map((edge) => edge.target));
  const byPosition = [...spec.nodes].sort((a, b) => a.position.x - b.position.x || a.position.y - b.position.y);
  const roots = byPosition
    .filter((node) => !incoming.has(node.id))
    .sort((a, b) => Number(isTrigger(b.kind)) - Number(isTrigger(a.kind)));
  const order: string[] = [];
  const seen = new Set<string>();
  const queue = roots.map((node) => node.id);
  while (queue.length) {
    const id = queue.shift() as string;
    if (seen.has(id) || !ids.has(id)) continue;
    seen.add(id);
    order.push(id);
    for (const edge of spec.edges) if (edge.source === id && !seen.has(edge.target)) queue.push(edge.target);
  }
  for (const node of byPosition) if (!seen.has(node.id)) order.push(node.id);
  return order;
}
