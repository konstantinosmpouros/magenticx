import type {
  WorkflowBuilderIssue,
  WorkflowFormField,
  WorkflowNodeKindInfo,
  WorkflowSpec,
  WorkflowToolCatalog,
  WorkflowValidationIssue,
} from "@/shared/lib/types";
import {
  CODE_KIND,
  END_KIND,
  LLM_KIND,
  LOOP_CONTINUE,
  LOOP_KIND,
  findCycle,
  isTriggerKind,
  kindInfoOf,
  reachableFrom,
} from "./graph";
import { wt } from "@/features/workflows/lib/i18n";
import { nodeBranches, nodeHasPlainOut } from "@/features/workflows/lib/nodeCard";
import { settingsProblems } from "./stepSettings";
import { FIELD_NAME_PATTERN, NODE_ID_PATTERN, RESERVED_NAMES } from "./ids";
import { SCHEDULE_TRIGGER_KIND, scheduleConfigProblems } from "./schedule";
import { WORKFLOW_TRIGGER_KIND, workflowTriggerProblems } from "./workflowTrigger";
import { CODE_CONTEXT_KEY } from "./consts";
import { configProblems, fieldsFromSchema } from "./schemaForm";
import { asContext } from "./stepData";
import { asToolRef, findTool, toolArgProblems } from "./toolArgs";
import { matchesType } from "./values";
import { variableNames } from "./variables";

/**
 * The builder's own checks, run on every change: a mirror of the engine's
 * validator (`docs/flows/workflows.md` § Phase 4) for everything it can see
 * without the server — the name, one trigger, ids, each node's config against
 * its kind's schema (the schedule trigger's against the engine's own rules),
 * the edges and branches, loops, reachability, cycles, inputs, the variables
 * Set steps write and End steps keep, and template paths that name nothing
 * (`state.<name>` names a variable some Set step writes; `nodes.<id>.outputs.<n>`
 * reads one run of a step), and — once the tool list is in (`tools`) — a tool
 * step's arguments against its tool's schema. The server's validate (debounced, and on
 * save) has the last word; its issues are mapped onto the same nodes and
 * fields by `placeServerIssues`.
 */

export const MAX_NODES = 50;
export const MAX_EDGES = 200;
export const MAX_FIELDS = 32;

const VALUE_TYPES = new Set(["string", "number", "boolean", "object", "array"]);

/** Form fields per kind, read once per catalogue entry. */
const fieldCache = new WeakMap<WorkflowNodeKindInfo, WorkflowFormField[]>();
export function kindFields(info: WorkflowNodeKindInfo): WorkflowFormField[] {
  let fields = fieldCache.get(info);
  if (!fields) {
    fields = fieldsFromSchema(info.configSchema);
    fieldCache.set(info, fields);
  }
  return fields;
}

const TEMPLATE_REF = /\{\{\s*([^{}]*?)\s*\}\}/g;

/**
 * Every `{{…}}` path in a config's string values, and every rule `path`, each
 * with the top-level config field that holds it (`config.url`): an issue about
 * a reference sits under the field being typed in, never in a box above the
 * form (which pushed the field down and back on every keystroke that made or
 * mended a bad reference).
 */
function referencedPaths(config: Record<string, unknown>): Array<{ path: string; field: string }> {
  const found: Array<{ path: string; field: string }> = [];
  const walk = (value: unknown, key: string | null, field: string) => {
    if (typeof value === "string") {
      if (key === "path") found.push({ path: value.trim(), field });
      for (const match of value.matchAll(TEMPLATE_REF)) found.push({ path: match[1], field });
      return;
    }
    if (Array.isArray(value)) value.forEach((item) => walk(item, null, field));
    else if (value && typeof value === "object") {
      for (const [childKey, child] of Object.entries(value)) walk(child, childKey, field);
    }
  };
  for (const [key, value] of Object.entries(config)) walk(value, key, `config.${key}`);
  return found.filter((entry) => Boolean(entry.path));
}

export function checkSpec(
  spec: WorkflowSpec,
  catalog: readonly WorkflowNodeKindInfo[],
  /** The tools a tool step may call; without it (not loaded, failed) arguments are left to the server. */
  tools: WorkflowToolCatalog | null = null,
): WorkflowBuilderIssue[] {
  const issues: WorkflowBuilderIssue[] = [];
  const add = (nodeId: string | null, field: string, message: string, severity: "error" | "warning" = "error") =>
    issues.push({
      id: `client:${nodeId ?? "$"}:${field}:${message}`,
      nodeId,
      field,
      message,
      severity,
      source: "client",
    });
  const catalogKnown = catalog.length > 0;

  // ---- the workflow ----
  if (!spec.name.trim()) add(null, "name", wt("validate.name"));
  else if (spec.name.trim().length > 120) add(null, "name", wt("validate.nameMax", { max: 120 }));
  if ((spec.description ?? "").length > 2000) add(null, "description", wt("validate.descriptionMax", { max: 2000 }));
  if (spec.nodes.length > MAX_NODES) add(null, "nodes", wt("validate.maxSteps", { max: MAX_NODES }));
  if (spec.edges.length > MAX_EDGES) add(null, "edges", wt("validate.maxEdges", { max: MAX_EDGES }));
  if (spec.inputs.length > MAX_FIELDS) add(null, "inputs", wt("validate.maxInputs", { max: MAX_FIELDS }));

  const inputNames = new Set<string>();
  spec.inputs.forEach((input, index) => {
    const name = input.name.trim();
    const at = `inputs[${index}]`;
    if (!name) add(null, `${at}.name`, wt("validate.inputName"));
    else if (!FIELD_NAME_PATTERN.test(name)) add(null, `${at}.name`, wt("validate.identifier", { name }));
    else if (RESERVED_NAMES.has(name)) add(null, `${at}.name`, `'${name}' is reserved.`);
    else if (inputNames.has(name)) add(null, `${at}.name`, wt("validate.inputTwice", { name }));
    inputNames.add(name);
    if (!VALUE_TYPES.has(input.type)) add(null, `${at}.type`, wt("validate.pickType"));
    if (input.default !== undefined && input.default !== null && !matchesType(input.type, input.default)) {
      add(null, `${at}.default`, wt("validate.defaultType", { type: input.type }));
    }
  });

  // The variables: every name a Set step writes (nothing is declared).
  const variables = new Set(variableNames(spec));
  const notVariable = (name: string) => wt("validate.notVariable", { name });

  // ---- nodes ----
  const ids = new Set<string>();
  const triggers: string[] = [];
  for (const node of spec.nodes) {
    if (!NODE_ID_PATTERN.test(node.id)) add(node.id, "id", wt("validate.idPattern"));
    else if (ids.has(node.id)) add(node.id, "id", wt("validate.idTaken", { id: node.id }));
    else if (RESERVED_NAMES.has(node.id)) add(node.id, "id", `Id '${node.id}' is reserved.`);
    ids.add(node.id);
    if ((node.label ?? "").length > 120) add(node.id, "label", wt("validate.labelMax", { max: 120 }));
    const info = kindInfoOf(catalog, node.kind);
    if (!info) {
      if (catalogKnown) add(node.id, "kind", wt("validate.unknownKind", { kind: node.kind }));
    } else {
      // A kind the server can't run now (e.g. `code` with no sandbox): the
      // run would fail at this step, so say so up front, with the reason.
      if (info.available === false) {
        add(node.id, "kind", info.unavailableReason ?? wt("validate.kindUnavailable", { label: info.label }));
      }
      // The schedule trigger's config is checked as the engine checks it (its
      // schema alone can't say "exactly the kind's one spec field" or read
      // the static inputs against the declared ones).
      const problems =
        node.kind === SCHEDULE_TRIGGER_KIND
          ? scheduleConfigProblems(node.config, spec.inputs)
          : configProblems(kindFields(info), node.config);
      // After a workflow (plan 50 R9): its runs, like a schedule's, fill no inputs.
      if (node.kind === WORKFLOW_TRIGGER_KIND) problems.push(...workflowTriggerProblems(node.config, spec.inputs));
      for (const problem of problems) add(node.id, problem.field, problem.message);
      // "When it runs" (plan 50 R6): bounds, what the kind takes, a wired error path.
      for (const problem of settingsProblems(node, info, spec.edges)) add(node.id, problem.field, problem.message);
      // A Set step's variable map (`"x-widget": "assign"`): each name is one a
      // template reads as `state.<name>`, so an identifier.
      for (const field of kindFields(info).filter((entry) => entry.widget === "assign")) {
        const writes = node.config[field.key];
        if (!writes || typeof writes !== "object" || Array.isArray(writes)) continue;
        for (const name of Object.keys(writes)) {
          if (!FIELD_NAME_PATTERN.test(name)) {
            add(node.id, `config.${field.key}`, wt("validate.identifier", { name }));
          }
        }
      }
      // An End step's `keep` (`"x-widget": "keep"`): variables, each once.
      for (const field of kindFields(info).filter((entry) => entry.widget === "keep")) {
        const keep = node.config[field.key];
        if (!Array.isArray(keep)) continue;
        const seen = new Set<string>();
        for (const name of keep) {
          if (typeof name !== "string") continue;
          if (!variables.has(name)) add(node.id, `config.${field.key}`, notVariable(name));
          else if (seen.has(name)) add(node.id, `config.${field.key}`, wt("validate.keptTwice", { name }));
          seen.add(name);
        }
      }
      // The llm step's JSON mode needs the shape it asks the model for.
      if (node.kind === LLM_KIND && node.config.output === "json") {
        const schema = node.config.json_schema;
        if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
          add(node.id, "config.json_schema", wt("validate.jsonSchema"));
        }
      }
      // Data from earlier steps: picked steps exist and aren't this one; a
      // code step's context arrives as `steps` in input.json, so its inputs
      // can't use that key too.
      const contextField = kindFields(info).find((field) => field.widget === "context");
      if (contextField) {
        const context = asContext(node.config[contextField.key]);
        // The engine's paths: the picked list, and the reserved inputs key.
        const where = `config.${contextField.key}.steps`;
        if (context.mode === "steps") {
          for (const step of context.steps) {
            if (step === node.id) add(node.id, where, wt("validate.ownContext"));
            else if (!spec.nodes.some((other) => other.id === step)) add(node.id, where, wt("validate.notAStep", { step }));
          }
        }
        const inputs = node.config.inputs;
        if (
          node.kind === CODE_KIND &&
          context.mode !== "none" &&
          inputs &&
          typeof inputs === "object" &&
          CODE_CONTEXT_KEY in inputs
        ) {
          add(node.id, `config.inputs.${CODE_CONTEXT_KEY}`, wt("validate.reservedKey", { key: CODE_CONTEXT_KEY }));
        }
      }
      // A tool step's arguments (`"x-widget": "tool_args"`), against the picked
      // tool's input schema when the tool list knows it.
      const toolField = kindFields(info).find((field) => field.widget === "tool");
      const argsField = kindFields(info).find((field) => field.widget === "tool_args");
      if (toolField && argsField && tools) {
        const tool = findTool(tools.tools, asToolRef(node.config[toolField.key]));
        if (tool) {
          for (const problem of toolArgProblems(tool, node.config[argsField.key], `config.${argsField.key}`)) {
            add(node.id, problem.field, problem.message);
          }
        }
      }
      // A shared conversation names another llm step.
      for (const field of kindFields(info).filter((entry) => entry.widget === "thread")) {
        const thread = node.config[field.key];
        if (typeof thread !== "string" || !thread || thread === node.id) continue;
        if (!spec.nodes.some((other) => other.id === thread && other.kind === LLM_KIND)) {
          add(node.id, `config.${field.key}`, wt("validate.notLlmStep", { thread }));
        }
      }
    }
    if (isTriggerKind(catalog, node.kind)) triggers.push(node.id);

    // A schedule trigger is not templated: a `{{` in its inputs is plain text;
    // nor is a code field (`"x-widget": "code"`): its braces are the program's.
    const templated = node.kind !== SCHEDULE_TRIGGER_KIND;
    const untemplated = new Set(
      info ? kindFields(info).filter((f) => f.widget === "code").map((f) => `config.${f.key}`) : [],
    );
    const references = templated ? referencedPaths(node.config).filter((ref) => !untemplated.has(ref.field)) : [];
    for (const { path, field } of references) {
      const [root, name] = path.split(".");
      if (root === "input" && name && !inputNames.has(name)) {
        add(node.id, field, wt("validate.undeclaredInput", { path, name }));
      } else if (root === "state" && name && !variables.has(name)) {
        add(node.id, field, notVariable(name));
      } else if (root === "nodes" && name && !spec.nodes.some((other) => other.id === name)) {
        add(node.id, field, wt("validate.unknownStep", { path, name }));
      }
    }
  }
  if (triggers.length !== 1) {
    add(
      null,
      "nodes",
      triggers.length ? wt("validate.oneTrigger") : wt("validate.addTrigger"),
    );
  }

  // ---- edges ----
  const used = new Set<string>();
  spec.edges.forEach((edge, index) => {
    const from = spec.nodes.find((node) => node.id === edge.source);
    const to = spec.nodes.find((node) => node.id === edge.target);
    if (!from || !to) {
      add(from ? from.id : null, "edges", wt("validate.edgeMissingStep", { index: index + 1 }));
      return;
    }
    if (isTriggerKind(catalog, to.kind)) add(to.id, "edges", wt("validate.intoTrigger"));
    if (from.kind === END_KIND) add(from.id, "edges", wt("validate.endNoOut"));
    const info = kindInfoOf(catalog, from.kind);
    const branches = nodeBranches(from, info);
    const branch = edge.branch ?? null;
    if (info && !nodeHasPlainOut(from, info) && !branch) {
      add(from.id, "edges", wt("validate.needBranch", { branches: branches.join(", ") }));
    } else if (info && !branches.length && branch) {
      add(from.id, "edges", wt("validate.noBranch", { id: from.id }));
    } else if (info && branch && !branches.includes(branch)) {
      add(from.id, "edges", wt("validate.branchGone", { branch }));
    }
    // A branch leads to one step; plain connections may be several (parallel
    // paths — their structure is the server's check), never the same twice.
    const key = branch ? `${edge.source}\u0000${branch}` : `${edge.source}\u0000\u0000${edge.target}`;
    if (used.has(key)) {
      add(from.id, "edges", branch ? wt("validate.branchTwice", { branch }) : wt("validate.connectedTwice"));
    }
    used.add(key);
  });

  for (const node of spec.nodes) {
    if (node.kind !== LOOP_KIND) continue;
    if (!spec.edges.some((edge) => edge.source === node.id && edge.branch === LOOP_CONTINUE)) {
      add(node.id, "edges", wt("validate.loopContinue"));
    }
  }

  if (triggers.length === 1) {
    const reachable = reachableFrom(triggers[0], spec.edges);
    for (const node of spec.nodes) {
      if (!reachable.has(node.id)) add(node.id, "edges", wt("validate.unreachable"));
    }
  }

  const cycle = findCycle(spec);
  if (cycle) {
    add(cycle[0], "edges", wt("validate.cycle", { cycle: cycle.join(" → ") }));
  }

  if (spec.nodes.length > 1 && !spec.nodes.some((node) => node.kind === END_KIND)) {
    add(null, "nodes", wt("validate.addEnd"), "warning");
  }
  return issues;
}

/**
 * The server's issues (index-based paths, `nodes[2].config.url`) placed like
 * the builder's own: on the node they name, with the field relative to it.
 * Paths are resolved against the spec they were checked on.
 */
export function placeServerIssues(
  errors: readonly WorkflowValidationIssue[],
  checked: WorkflowSpec,
): WorkflowBuilderIssue[] {
  return errors.map((error, index) => {
    let nodeId = error.nodeId;
    let field = error.path || "$";
    const nodeMatch = /^nodes\[(\d+)\](?:\.(.*))?$/.exec(field);
    if (nodeMatch) {
      nodeId = nodeId ?? checked.nodes[Number(nodeMatch[1])]?.id ?? null;
      field = nodeMatch[2] ?? "id";
    } else if (/^edges\[\d+\]/.test(field)) {
      if (!nodeId) {
        const edge = checked.edges[Number(/^edges\[(\d+)\]/.exec(field)?.[1])];
        nodeId = edge?.source ?? null;
      }
      field = "edges";
    } else if (nodeId && field === "nodes") {
      field = "edges";
    }
    return {
      id: `server:${index}:${nodeId ?? "$"}:${field}:${error.message}`,
      nodeId,
      field,
      message: error.message,
      // A warning (e.g. a side-effecting step with no Approval before it) never blocks Publish.
      severity: error.severity === "warning" ? ("warning" as const) : ("error" as const),
      source: "server" as const,
    };
  });
}

/** Client and server issues together, a server issue dropped when the client already says the same. */
export function mergeIssues(
  client: readonly WorkflowBuilderIssue[],
  server: readonly WorkflowBuilderIssue[],
): WorkflowBuilderIssue[] {
  const seen = new Set(client.map((issue) => `${issue.nodeId}:${issue.field}`));
  return [...client, ...server.filter((issue) => !seen.has(`${issue.nodeId}:${issue.field}`))];
}

/** Error count per node, for the cards' badges. */
export function issueCountByNode(issues: readonly WorkflowBuilderIssue[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    if (!issue.nodeId) continue;
    counts.set(issue.nodeId, (counts.get(issue.nodeId) ?? 0) + 1);
  }
  return counts;
}

/** Whether an issue sits on `field` or inside it (`config.cases` holds `config.cases[0].name`). */
export const issueIsOn = (issue: WorkflowBuilderIssue, field: string): boolean =>
  issue.field === field || issue.field.startsWith(`${field}.`) || issue.field.startsWith(`${field}[`);
