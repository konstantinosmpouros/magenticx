/**
 * The two approvals of a workflow an agent builds, in words: the one at its end
 * (`workflow_finish`), and the test of a step that sends or changes something
 * outside (`workflow_test_step`). What they show is what the backend read from
 * the workflow itself (`hitlFacts`), never only what the model says about it;
 * without it, just the name the call gives. Pure.
 */
import { hitlFacts } from "@/features/inference/hitl";
import { i18n } from "@/shared/lib/i18n";

import { records, word } from "./conversationTools";
import { mcpServerTitle, mcpToolTitle } from "./mcpToolPresentation";
import { scheduleWords } from "./scheduleTools";
import { humaniseName, knownToolTitle } from "./toolPresentation";

export const FINISH_WORKFLOW_TOOL = "workflow_finish";
export const TEST_STEP_TOOL = "workflow_test_step";

type Args = Record<string, unknown>;
type Row = { label: string; value: string; group?: string };

/** An approval as both the card and its record in the chat read it. */
type WorkflowAsk = {
  verb: string;
  subject: string;
  /** When it runs, or which workflow a tested step is of. */
  facts: string[];
  rows: Row[];
  /** The tested step's own arguments: shown as the card shows any call's. */
  args?: Args;
};

export const isWorkflowAsk = (tool: string): boolean => tool === FINISH_WORKFLOW_TOOL || tool === TEST_STEP_TOOL;

/** What a step does outside, without a tool's own name: `Gmail · Send email`, `Calls api.acme.com`. */
function doesWhat(tool: string, server: string): string {
  if (tool === "agent") return i18n.t("chat:workflowAsk.agentActs");
  if (!tool || tool === "fetch") {
    return server ? i18n.t("chat:workflowAsk.callsServer", { server }) : i18n.t("chat:workflowAsk.callsAny");
  }
  if (tool.includes("__")) return mcpToolTitle(tool, server || undefined);
  return server ? `${mcpServerTitle(server)} · ${humaniseName(tool)}` : (knownToolTitle(tool, null) ?? humaniseName(tool));
}

/** Who a step's message goes to: everyone it names, and whoever the run's own data gives; "" when to nobody. */
function goesTo(change: Args): string {
  const who = [
    ...texts(change.to),
    ...(change.toFromData === true ? [i18n.t("chat:workflowAsk.fromData")] : []),
  ].join(", ");
  return who ? i18n.t("chat:workflowAsk.to", { who }) : "";
}

/** When the workflow runs, from its own start step. */
function whenItRuns(facts: Args): string {
  const schedule = facts.schedule && typeof facts.schedule === "object" ? (facts.schedule as Args) : null;
  if (schedule) {
    const kind = word(schedule, "kind");
    return scheduleWords({
      scheduleKind: kind === "once" ? "one_off" : kind,
      scheduleSpec: (schedule.spec ?? {}) as Args,
      timezone: word(schedule, "timezone") || null,
    });
  }
  const after = word(facts, "after");
  return after ? i18n.t("chat:workflowAsk.after", { name: after }) : i18n.t("chat:workflowAsk.byHand");
}

const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "") : [];

/** Rows under one name, numbered: never a list inside a value. */
const numbered = (group: string, values: string[]): Row[] =>
  values.map((value, index) => ({ group, label: String(index + 1), value }));

function finishAsk(args: Args | null, facts: Args | null): WorkflowAsk {
  const existing = facts?.existing === true;
  const ask = {
    verb: i18n.t(existing ? "chat:workflowAsk.change" : "chat:workflowAsk.turnOn"),
    subject: word(facts, "name") || word(args, "name"),
    facts: facts ? [whenItRuns(facts)] : [],
  };
  if (!facts) return { ...ask, rows: [] };
  const changes = records(facts.changes).map((item) => {
    const step = word(item, "step");
    const what = [doesWhat(word(item, "tool"), word(item, "server")), goesTo(item)].filter(Boolean).join(" · ");
    return step ? `${step}: ${what}` : what;
  });
  return {
    ...ask,
    rows: [
      ...(facts.ownChanges === true
        ? [{ label: i18n.t("chat:workflowAsk.alsoLive"), value: i18n.t("chat:workflowAsk.ownChanges") }]
        : []),
      ...numbered(i18n.t("chat:workflowAsk.needs"), texts(facts.needs)),
      ...numbered(i18n.t("chat:workflowAsk.changes"), changes),
      ...numbered(i18n.t("chat:workflowAsk.steps"), texts(facts.steps)),
    ],
  };
}

function testAsk(facts: Args | null): WorkflowAsk {
  const workflow = word(facts, "workflow");
  const tool = word(facts, "tool") || (word(facts, "kind") === "agent" ? "agent" : "");
  return {
    verb: i18n.t("chat:workflowAsk.test"),
    subject: word(facts, "step"),
    facts: [i18n.t("chat:workflowAsk.forReal"), ...(workflow ? [workflow] : [])],
    rows: facts ? [{ label: i18n.t("chat:workflowAsk.does"), value: doesWhat(tool, word(facts, "server")) }] : [],
    args: facts?.args && typeof facts.args === "object" ? (facts.args as Args) : undefined,
  };
}

/** One of the two calls as an ask; `description` is the approval request's own text. */
export const workflowAsk = (tool: string, args: Args | null, description: string | undefined): WorkflowAsk =>
  tool === TEST_STEP_TOOL ? testAsk(hitlFacts(description, "Workflow test")) : finishAsk(args, hitlFacts(description, "Workflow"));
