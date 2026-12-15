/**
 * What "How to write an agent.yaml" says, kept apart from how it is drawn
 * (components/builder/YamlHelp): the example, the field reference and the
 * mapping from an issue's path to the field it is about, so the import
 * result's "What's this?" opens the help at the right row.
 *
 * The rules mirror the agents service's (agentRules.ts, `user_agents.py`); the
 * models and built-in tools are not listed here at all — the help reads them
 * live from the catalogs, so it can't fall behind the server.
 */
import {
  FILE_EXTENSIONS,
  MAX_DESCRIPTION_CHARS,
  MAX_FILES,
  MAX_NAME_CHARS,
  MAX_PATH_DEPTH,
  MAX_PROMPT_BYTES,
  MAX_SUBAGENT_DEPTH,
  MAX_SUBAGENT_NAME_CHARS,
} from "./agentRules";
import { agentsT, type AgentsT } from "./i18n";

export const EXAMPLE_AGENT_YAML = `# agent.yaml: a market researcher with a three-level team.
name: Market Researcher          # required, at most ${MAX_NAME_CHARS} characters
slug: market-researcher          # optional: built from the name; fixed once created
description: Scans filings and news and writes a short, sourced brief.
icon: telescope                  # a Lucide icon name (lucide.dev/icons)
model: openai:gpt-5              # or {main: openai:gpt-5}
memory: true                     # remember lasting facts between conversations

# The main instructions: written here, or a file sent along (./AGENT.md).
prompt: |
  You are Market Researcher. Given a company, you gather recent filings
  and news, have every claim checked, and write a one-page brief.

tools:                           # MCP tools; the built-in ones are always on
  - server_id: web
    tool_name: search
skills:                          # names from your skill pool (remove if not in yours)
  - company-briefs

subagents:
  - name: researcher             # lowercase words joined by hyphens
    description: Finds recent filings and news about one company.
    prompt: |
      You research one company. Return the facts you find, each with its source.
    tools:                       # some of the agent's tools; leave out to get them all
      - server_id: web
        tool_name: search
    subagents:
      - name: fact-checker
        description: Checks one claim against a second, independent source.
        prompt: Check the claim you are given against a second source and say if it holds.
        model: openai:gpt-4o-mini   # its own model; leave out to use the one above
        subagents:
          - name: source-checker   # the third level: the deepest a team goes
            description: Judges whether a source is reliable and current.
            prompt: Rate the source you are given and say why.
  - name: writer
    description: Turns checked findings into a one-page brief.
    prompt: Write a clear one-page brief from the findings you are given.

hitl:                            # ask before these run (true) or not (false)
  write_file: false
  search: true
`;

/** A field of the reference: its anchor, whether it must be there, and what it means. */
export type HelpField = {
  id: string;
  /** As written in the YAML. */
  label: string;
  required: boolean;
  meaning: string;
  rules: string[];
  /** Where the live list goes (the models; the built-in tools). */
  live?: "models" | "builtins";
};

/** The reference's rows, in the language on screen (`t` is the "agents" translator). */
export const helpFields = (t: AgentsT = agentsT()): HelpField[] => {
  const kib = MAX_PROMPT_BYTES / 1024;
  return [
    {
      id: "name",
      label: "name",
      required: true,
      meaning: t("yamlHelp.fields.name.meaning"),
      rules: [t("yamlHelp.fields.name.max", { max: MAX_NAME_CHARS }), t("yamlHelp.fields.name.latin")],
    },
    {
      id: "slug",
      label: "slug",
      required: false,
      meaning: t("yamlHelp.fields.slug.meaning"),
      rules: [t("yamlHelp.fields.slug.shape"), t("yamlHelp.fields.slug.fixed")],
    },
    {
      id: "description",
      label: "description",
      required: false,
      meaning: t("yamlHelp.fields.description.meaning"),
      rules: [t("yamlHelp.fields.description.max", { max: MAX_DESCRIPTION_CHARS })],
    },
    {
      id: "icon",
      label: "icon",
      required: false,
      meaning: t("yamlHelp.fields.icon.meaning"),
      rules: [],
    },
    {
      id: "prompt",
      label: "prompt",
      required: true,
      meaning: t("yamlHelp.fields.prompt.meaning"),
      rules: [
        t("yamlHelp.fields.prompt.inline"),
        t("yamlHelp.fields.prompt.saved"),
        t("yamlHelp.maxKib", { kib }),
      ],
    },
    {
      id: "model",
      label: "model",
      required: false,
      meaning: t("yamlHelp.fields.model.meaning"),
      rules: [t("yamlHelp.fields.model.oneOf")],
      live: "models",
    },
    {
      id: "memory",
      label: "memory",
      required: false,
      meaning: t("yamlHelp.fields.memory.meaning"),
      rules: [],
    },
    {
      id: "tools",
      label: "tools",
      required: false,
      meaning: t("yamlHelp.fields.tools.meaning"),
      rules: [t("yamlHelp.fields.tools.gateway"), t("yamlHelp.fields.tools.builtins")],
      live: "builtins",
    },
    {
      id: "skills",
      label: "skills",
      required: false,
      meaning: t("yamlHelp.fields.skills.meaning"),
      rules: [t("yamlHelp.fields.skills.pool")],
    },
    {
      id: "subagents",
      label: "subagents",
      required: false,
      meaning: t("yamlHelp.fields.subagents.meaning"),
      rules: [t("yamlHelp.fields.subagents.depth", { max: MAX_SUBAGENT_DEPTH })],
    },
    {
      id: "subagents.name",
      label: "subagents[].name",
      required: true,
      meaning: t("yamlHelp.fields.subName.meaning"),
      rules: [
        t("yamlHelp.fields.subName.shape", { max: MAX_SUBAGENT_NAME_CHARS }),
        t("yamlHelp.fields.subName.unique"),
      ],
    },
    {
      id: "subagents.description",
      label: "subagents[].description",
      required: true,
      meaning: t("yamlHelp.fields.subDescription.meaning"),
      rules: [t("yamlHelp.fields.subDescription.max")],
    },
    {
      id: "subagents.prompt",
      label: "subagents[].prompt",
      required: true,
      meaning: t("yamlHelp.fields.subPrompt.meaning"),
      rules: [t("yamlHelp.fields.subPrompt.saved"), t("yamlHelp.maxKib", { kib })],
    },
    {
      id: "subagents.model",
      label: "subagents[].model",
      required: false,
      meaning: t("yamlHelp.fields.subModel.meaning"),
      rules: [],
    },
    {
      id: "subagents.tools",
      label: "subagents[].tools",
      required: false,
      meaning: t("yamlHelp.fields.subTools.meaning"),
      rules: [t("yamlHelp.fields.subTools.parent")],
    },
    {
      id: "subagents.subagents",
      label: "subagents[].subagents",
      required: false,
      meaning: t("yamlHelp.fields.subTeam.meaning"),
      rules: [t("yamlHelp.fields.subTeam.last", { max: MAX_SUBAGENT_DEPTH })],
    },
    {
      id: "hitl",
      label: "hitl",
      required: false,
      meaning: t("yamlHelp.fields.hitl.meaning"),
      rules: [t("yamlHelp.fields.hitl.only"), t("yamlHelp.fields.hitl.execute"), t("yamlHelp.fields.hitl.defaults")],
    },
    {
      id: "id",
      label: "id · version · type",
      required: false,
      meaning: t("yamlHelp.fields.id.meaning"),
      rules: [],
    },
  ];
};

/** The ids `helpFieldFor` can land on: every row of the reference. */
const HELP_FIELD_IDS: ReadonlySet<string> = new Set([
  "name",
  "slug",
  "description",
  "icon",
  "prompt",
  "model",
  "memory",
  "tools",
  "skills",
  "subagents",
  "subagents.name",
  "subagents.description",
  "subagents.prompt",
  "subagents.model",
  "subagents.tools",
  "subagents.subagents",
  "hitl",
  "id",
]);

export const teamRules = (t: AgentsT = agentsT()): string[] => [
  t("yamlHelp.team.depth", { max: MAX_SUBAGENT_DEPTH }),
  t("yamlHelp.team.unique"),
  t("yamlHelp.team.names"),
  t("yamlHelp.team.description"),
  t("yamlHelp.team.tools"),
  t("yamlHelp.team.model"),
];

export const fileRules = (t: AgentsT = agentsT()): string[] => [
  t("yamlHelp.files.inline"),
  t("yamlHelp.files.layout"),
  t("yamlHelp.files.limits", {
    max: MAX_FILES,
    extensions: FILE_EXTENSIONS.join(" "),
    depth: MAX_PATH_DEPTH,
  }),
  t("yamlHelp.files.once"),
];

/**
 * Errors the server sends, and their fixes. `message` is the server's own
 * wording, which stays as sent (English); the fix is in the language on screen.
 */
export const commonErrors = (
  t: AgentsT = agentsT(),
): Array<{ message: string; fix: string; field?: string }> => [
  {
    message: "The YAML doesn't parse (line 12, column 3): …",
    fix: t("yamlHelp.errors.parse"),
  },
  {
    message: "'openai:…' is not a model agents can use here.",
    fix: t("yamlHelp.errors.model"),
    field: "model",
  },
  {
    message: "Lists tools the agent does not have: …",
    fix: t("yamlHelp.errors.tools"),
    field: "subagents.tools",
  },
  {
    message: "Sub-agent '… > …' is 4 levels below the agent; at most 3 are allowed.",
    fix: t("yamlHelp.errors.depth"),
    field: "subagents",
  },
  {
    message: "A sub-agent needs a description: it is how its agent decides to use it.",
    fix: t("yamlHelp.errors.description"),
    field: "subagents.description",
  },
  {
    message: "The prompt points at '…', which is not among the uploaded files.",
    fix: t("yamlHelp.errors.promptFile"),
    field: "prompt",
  },
  {
    message: "Sub-agent name '…' must be lowercase words joined by hyphens.",
    fix: t("yamlHelp.errors.subName"),
    field: "subagents.name",
  },
  {
    message: "Skill '…' is not in your skill pool.",
    fix: t("yamlHelp.errors.skill"),
    field: "skills",
  },
  {
    message: "…/… isn't offered by the MCP gateway.",
    fix: t("yamlHelp.errors.gateway"),
    field: "tools",
  },
];

const SUB_HELP = new Set(["name", "description", "prompt", "model", "tools", "subagents"]);

/**
 * The help row an issue's path is about (`subagents.0.tools` → `subagents.tools`,
 * `model.main` → `model`), or "errors" for one about the YAML as a whole.
 */
export function helpFieldFor(path: string): string {
  if (!path) return "errors";
  if (/^files\[/.test(path) || path === "files") return "files";
  const parts = path.split(".");
  if (parts[0] === "subagents") {
    let at = 0;
    while (parts[at] === "subagents" && /^\d+$/.test(parts[at + 1] ?? "")) at += 2;
    const field = parts[at];
    return field && SUB_HELP.has(field) ? `subagents.${field}` : "subagents";
  }
  if (parts[0] === "hitl") return "hitl";
  if (parts[0] === "version" || parts[0] === "type") return "id";
  return HELP_FIELD_IDS.has(parts[0]) ? parts[0] : "errors";
}

/** A help row's element id, for links into it. */
export const helpAnchor = (id: string) => `yaml-help-${id.replace(/[^a-z0-9]+/gi, "-")}`;
