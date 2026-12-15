/* eslint-disable no-restricted-syntax -- English source text of the templates; starterText() serves the localized copy */
/**
 * The new-workflow start page's starter templates (plan 50 R1): ready-made
 * specs the builder opens from `/workflows/new?template=<id>`, built only from
 * kinds the engine runs today. Each is a starting point, not a finished
 * workflow: what only the user can say (which tool, which page) is left for
 * the builder's checks to ask for ("Pick a tool."), and nothing is saved until
 * the user saves it.
 *
 * Positions are laid out here with the canvas's own layout (`lib/layout.ts`),
 * so a template opens tidy without needing the catalogue. A cron trigger is
 * read in the user's own time zone (`workflowTemplateSpec`).
 */
import type {
  WorkflowEdgeDef,
  WorkflowNodeDef,
  WorkflowSpec,
  WorkflowStarterTemplate,
} from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";
import { snap } from "@/features/workflows/lib/builder/draft";
import { SCHEDULE_TRIGGER_KIND } from "@/features/workflows/lib/builder/schedule";
import { cardHandleTop, layoutWorkflow } from "@/features/workflows/lib/layout";
import { nodeCardHeight } from "@/features/workflows/lib/nodeCard";

type Step = Omit<WorkflowNodeDef, "position">;
/** `[source, target, branch?]`. */
type Link = [string, string, string?];

const step = (
  id: string,
  kind: string,
  label: string,
  config: Record<string, unknown> = {},
): Step => ({
  id,
  kind,
  label,
  config,
});

const every = (seconds: number) => ({
  schedule_kind: "interval",
  schedule_spec: { interval_seconds: seconds },
  timezone: null,
  enabled: true,
});

const cron = (expr: string) => ({
  schedule_kind: "cron",
  schedule_spec: { cron_expr: expr },
  timezone: null,
  enabled: true,
});

/**
 * Lay a template out left to right, as Tidy up does. Every branch a template
 * uses is wired, so a node's branches are the ones its edges leave by.
 */
function laidOut(
  spec: Omit<WorkflowSpec, "nodes" | "edges">,
  steps: Step[],
  links: Link[],
): WorkflowSpec {
  const edges: WorkflowEdgeDef[] = links.map(([source, target, branch], index) => ({
    id: `e${index + 1}`,
    source,
    target,
    branch: branch ?? null,
  }));
  const branchesOf = new Map<string, string[]>();
  for (const edge of edges) {
    if (!edge.branch) continue;
    const list = branchesOf.get(edge.source) ?? [];
    if (!list.includes(edge.branch)) list.push(edge.branch);
    branchesOf.set(edge.source, list);
  }
  const { positions } = layoutWorkflow(steps, edges, {
    heightOf: (id) => nodeCardHeight(branchesOf.get(id)?.length ?? 0),
    handleTop: (id, branch) => cardHandleTop(branchesOf.get(id) ?? [], branch),
    isTrigger: (id) => steps.find((entry) => entry.id === id)?.kind.startsWith("trigger.") ?? false,
  });
  const nodes = steps.map((entry) => ({
    ...entry,
    position: snap(positions[entry.id] ?? { x: 0, y: 0 }),
  }));
  return { ...spec, nodes, edges };
}

const CRUNCH_SCRIPT = `import csv
import io
import json

with open("/conversation/input/input.json") as f:
    data = json.load(f)

rows = list(csv.DictReader(io.StringIO(data.get("csv") or "")))
summary = {
    "rows": len(rows),
    "columns": list(rows[0].keys()) if rows else [],
}
print(json.dumps(summary))
`;

export const WORKFLOW_TEMPLATES: readonly WorkflowStarterTemplate[] = [
  {
    id: "triage",
    name: "Triage support tickets",
    blurb: "A model sorts new tickets; urgent ones open an issue after you approve.",
    category: "Support",
    uses: "Your helpdesk API · an issue tracker tool",
    spec: laidOut(
      {
        version: 1,
        name: "Triage support tickets",
        description: "Sorts new tickets; urgent ones open an issue after you approve.",
        inputs: [
          {
            name: "tickets_url",
            type: "string",
            required: false,
            default: "https://example.com/api/tickets?status=new",
            description: "Where the new tickets are listed (JSON).",
          },
        ],
      },
      [
        step("start", SCHEDULE_TRIGGER_KIND, "Every 15 minutes", every(900)),
        step("tickets", "fetch", "Read new tickets", {
          method: "GET",
          url: "{{input.tickets_url}}",
        }),
        step("sort", "llm", "Sort the tickets", {
          prompt:
            "Read these new support tickets. Say whether any of them is urgent, and summarise the urgent ones in a few lines.\n\n{{nodes.tickets.output.body}}",
          output: "json",
          json_schema: {
            type: "object",
            properties: {
              urgent: { type: "boolean", description: "At least one ticket is urgent." },
              summary: { type: "string", description: "The urgent tickets, in a few lines." },
            },
            required: ["urgent", "summary"],
          },
        }),
        step("is_urgent", "condition", "Anything urgent?", {
          mode: "all",
          rules: [{ path: "nodes.sort.output.data.urgent", op: "eq", value: true }],
        }),
        step("approve", "approval", "Approve the issue", {
          message: "Open an issue for the urgent tickets?",
          payload: "{{nodes.sort.output.data.summary}}",
        }),
        step("open_issue", "tool", "Open an issue", {
          args: { title: "Urgent support tickets", body: "{{nodes.sort.output.data.summary}}" },
        }),
        step("done", "end", "Done"),
      ],
      [
        ["start", "tickets"],
        ["tickets", "sort"],
        ["sort", "is_urgent"],
        ["is_urgent", "approve", "true"],
        ["is_urgent", "done", "false"],
        ["approve", "open_issue", "approved"],
        ["approve", "done", "rejected"],
        ["open_issue", "done"],
      ],
    ),
  },
  {
    id: "digest",
    name: "Daily news digest",
    blurb: "Search the topics you follow and get one short, sourced brief.",
    category: "Research",
    uses: "A web search tool",
    spec: laidOut(
      {
        version: 1,
        name: "Daily news digest",
        description: "Searches the topics you follow and writes one short, sourced brief.",
        inputs: [
          {
            name: "topics",
            type: "string",
            required: false,
            default: "AI agents",
            description: "What to search for.",
          },
        ],
      },
      [
        step("start", SCHEDULE_TRIGGER_KIND, "Every day at 08:00", cron("0 8 * * *")),
        step("search", "tool", "Search the web", { args: { query: "{{input.topics}}" } }),
        step("brief", "llm", "Write the brief", {
          prompt:
            "Write a short brief on {{input.topics}} from these search results. Keep a source link with every point.\n\n{{nodes.search.output.result}}",
        }),
        step("done", "end", "Done", { outputs: { brief: "{{nodes.brief.output.text}}" } }),
      ],
      [
        ["start", "search"],
        ["search", "brief"],
        ["brief", "done"],
      ],
    ),
  },
  {
    id: "watch",
    name: "Watch a page for changes",
    blurb: "Fetch a page every hour and tell you only when it really changed.",
    category: "Personal",
    uses: "Any public URL",
    spec: laidOut(
      {
        version: 1,
        name: "Watch a page for changes",
        description: "Fetches a page every hour and says what changed, only when it did.",
        inputs: [
          {
            name: "url",
            type: "string",
            required: false,
            default: "https://example.com",
            description: "The page to watch.",
          },
        ],
      },
      [
        step("start", SCHEDULE_TRIGGER_KIND, "Every hour", every(3600)),
        step("page", "fetch", "Read the page", {
          method: "GET",
          url: "{{input.url}}",
          response_type: "text",
        }),
        step("changed", "condition", "Changed?", {
          mode: "all",
          rules: [{ path: "nodes.page.output.body", op: "ne", value: "{{state.last_page}}" }],
        }),
        step("remember", "set", "Remember the page", {
          values: { last_page: "{{nodes.page.output.body}}" },
        }),
        step("summary", "llm", "Say what changed", {
          prompt:
            "This page changed since the last check. Say in two sentences what is new.\n\nBefore:\n{{state.last_page}}\n\nNow:\n{{nodes.page.output.body}}",
        }),
        step("report", "end", "Report the change", {
          outputs: { change: "{{nodes.summary.output.text}}" },
          keep: ["last_page"],
        }),
        step("unchanged", "end", "No change"),
      ],
      [
        ["start", "page"],
        ["page", "changed"],
        ["changed", "summary", "true"],
        ["changed", "unchanged", "false"],
        ["summary", "remember"],
        ["remember", "report"],
      ],
    ),
  },
  {
    id: "post",
    name: "Approve before posting",
    blurb: "A model drafts the post; nothing goes out until you approve it.",
    category: "Personal",
    uses: "A posting tool (Slack, Linear…)",
    spec: laidOut(
      {
        version: 1,
        name: "Approve before posting",
        description: "Drafts a post and sends it only after you approve it.",
        inputs: [
          {
            name: "topic",
            type: "string",
            required: true,
            default: null,
            description: "What the post is about.",
          },
        ],
      },
      [
        step("start", "trigger.manual", "Run by hand"),
        step("draft", "llm", "Draft the post", {
          prompt: "Draft a short, friendly post about {{input.topic}}. Plain text, no hashtags.",
        }),
        step("approve", "approval", "Approve the post", {
          message: "Post this?",
          payload: "{{nodes.draft.output.text}}",
        }),
        step("post", "tool", "Post it", { args: { text: "{{nodes.draft.output.text}}" } }),
        step("posted", "end", "Posted", { outputs: { post: "{{nodes.draft.output.text}}" } }),
        step("dropped", "end", "Not posted"),
      ],
      [
        ["start", "draft"],
        ["draft", "approve"],
        ["approve", "post", "approved"],
        ["approve", "dropped", "rejected"],
        ["post", "posted"],
      ],
    ),
  },
  {
    id: "report",
    name: "Weekly report from a sheet",
    blurb: "Python crunches the numbers, a model writes the story.",
    category: "Engineering",
    uses: "A CSV link · the sandbox",
    spec: laidOut(
      {
        version: 1,
        name: "Weekly report from a sheet",
        description: "Reads a sheet, crunches the numbers in Python and writes the week's report.",
        inputs: [
          {
            name: "csv_url",
            type: "string",
            required: false,
            default: "https://example.com/export.csv",
            description: "A CSV export of the sheet.",
          },
        ],
      },
      [
        step("start", SCHEDULE_TRIGGER_KIND, "Mondays at 09:00", cron("0 9 * * 1")),
        step("sheet", "fetch", "Read the sheet", {
          method: "GET",
          url: "{{input.csv_url}}",
          response_type: "text",
        }),
        step("crunch", "code", "Crunch the numbers", {
          code: CRUNCH_SCRIPT,
          inputs: { csv: "{{nodes.sheet.output.body}}" },
        }),
        step("write", "llm", "Write the report", {
          prompt:
            "Write this week's short report from these numbers.\n\n{{nodes.crunch.output.result}}",
        }),
        step("done", "end", "Done", { outputs: { report: "{{nodes.write.output.text}}" } }),
      ],
      [
        ["start", "sheet"],
        ["sheet", "crunch"],
        ["crunch", "write"],
        ["write", "done"],
      ],
    ),
  },
];

/**
 * A "workflows" string for a template's text, by its path under
 * `starter.<template id>` — or `fallback` (the English source above) when the
 * catalogue has none, so a new template still reads before it is translated.
 */
function starterText(path: string, fallback: string): string {
  const key = `workflows:starter.${path}`;
  return i18n.exists(key) ? (i18n.t(key as never) as string) : fallback;
}

/**
 * A template in the language on screen (plan 54): its card (name, blurb,
 * what it uses; the category is a fixed id, named at render) and the words its spec opens with (the workflow's
 * name and description, step names, input descriptions, approval questions).
 * Prompts and tool arguments stay as written: they are the model's
 * instructions, which the user edits. Called at render, never at load.
 */
export function localizeWorkflowTemplate(template: WorkflowStarterTemplate): WorkflowStarterTemplate {
  const id = template.id;
  const spec = structuredClone(template.spec);
  return {
    ...template,
    name: starterText(`${id}.name`, template.name),
    blurb: starterText(`${id}.blurb`, template.blurb),
    uses: starterText(`${id}.uses`, template.uses),
    spec: {
      ...spec,
      name: starterText(`${id}.name`, spec.name),
      description: starterText(`${id}.description`, spec.description ?? ""),
      inputs: spec.inputs.map((input) => ({
        ...input,
        description: starterText(`${id}.inputs.${input.name}`, input.description ?? ""),
      })),
      nodes: spec.nodes.map((node) => ({
        ...node,
        label: starterText(`${id}.steps.${node.id}`, node.label ?? ""),
        config:
          typeof node.config.message === "string"
            ? { ...node.config, message: starterText(`${id}.messages.${node.id}`, node.config.message) }
            : node.config,
      })),
    },
  };
}

/** The start page's templates, in the language on screen. */
export const localizedWorkflowTemplates = (): WorkflowStarterTemplate[] =>
  WORKFLOW_TEMPLATES.map(localizeWorkflowTemplate);

export const findWorkflowTemplate = (id: string): WorkflowStarterTemplate | null => {
  const template = WORKFLOW_TEMPLATES.find((entry) => entry.id === id);
  return template ? localizeWorkflowTemplate(template) : null;
};

/**
 * A template's spec to open in the builder: a fresh copy (the draft is the
 * user's to change), its cron schedules read in `timeZone` — the user's own,
 * so "08:00" means their morning.
 */
export function workflowTemplateSpec(
  template: WorkflowStarterTemplate,
  timeZone: string | null,
): WorkflowSpec {
  const spec = structuredClone(template.spec);
  return {
    ...spec,
    nodes: spec.nodes.map((node) =>
      node.kind === SCHEDULE_TRIGGER_KIND && node.config.schedule_kind === "cron"
        ? { ...node, config: { ...node.config, timezone: timeZone } }
        : node,
    ),
  };
}
