import {
  askUserQuestions,
  hitlActionRequests,
  isAskUserInterrupt,
  isGenericHitlDescription,
  type HitlActionRequest,
} from "@/features/inference/hitl";

import { i18n } from "@/shared/lib/i18n";

import { isHistoryRead, LOOK_BACK_TOOL } from "./lookBack";
import { mcpToolTitle } from "./mcpToolPresentation";
import { askedTimes, CREATE_SCHEDULE_TOOL, namedSchedules, scheduleFields, UPDATE_SCHEDULE_TOOL } from "./scheduleTools";
import { isWorkflowAsk, workflowAsk } from "./workflowTools";
import {
  asToolArgs,
  humaniseName,
  isMcpTool,
  languageForPath,
  knownToolTitle,
  titleFromArgs,
  toDiff,
  type ToolArgs,
  undoDoubleEscaping,
} from "./toolPresentation";

/**
 * What a person needs to decide on a gated tool call.
 *
 * LangChain's approval request is `{name, args, description}`, and the default
 * description is a Python repr of the arguments under "Tool execution requires
 * approval". Shown as-is, a sub-agent hand-off read as one line of escaped
 * `\n`s followed by the same arguments again as JSON. This module turns a
 * request into a short title plus the few fields that matter, each tagged with
 * the form it renders in (plain value, Markdown, code). Pure data — the
 * rendering is `message_parts/HitlActionSummary.tsx`, used by the approval bar
 * and by the approval's record in the conversation history alike, so both say
 * the same thing.
 *
 * Titles reuse the chain of thought's (`toolPresentation.ts`) wherever those
 * read as a request; only the ones written in the past tense ("Remembered …")
 * are restated here.
 */

export type ApprovalField =
  /** A short value shown beside its label; `mono` for paths and identifiers. */
  | { kind: "text"; label: string; value: string; mono?: boolean }
  /** Prose the model wrote (a sub-agent brief, a memory): rendered as Markdown. */
  | { kind: "markdown"; label?: string; value: string }
  /** Multi-line plain text, line breaks kept. */
  | { kind: "prose"; label?: string; value: string }
  /** A command, file content, a diff or structured data. `full`: never clipped
      behind "Show more" (a command to run must be read whole before approving). */
  | { kind: "code"; label?: string; value: string; language: string; full?: boolean };

export type ApprovalSummary = {
  title: string;
  fields: ApprovalField[];
  /** A description the agent wrote for this gate — never the middleware's default. */
  note?: string;
};

/** The title of a request that names no tool: the agent only wants to go on. */
const genericApprovalTitle = (): string => i18n.t("chat:approvalSummary.generic");

const str = (args: ToolArgs | null, key: string): string =>
  typeof args?.[key] === "string" ? (args[key] as string) : "";

const clip = (text: string, max = 60): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

const quote = (text: string) => `"${clip(text, 50)}"`;

// A string longer than this, or with a line break, is a block, not a value.
const INLINE_MAX = 120;

const isEmpty = (value: unknown): boolean =>
  value === undefined ||
  value === null ||
  (typeof value === "string" && value.trim() === "") ||
  (Array.isArray(value) && value.length === 0) ||
  (typeof value === "object" && !Array.isArray(value) && Object.keys(value as object).length === 0);

const isPrimitive = (value: unknown): value is string | number | boolean =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

/**
 * One argument as a field: short values inline, long text as a block, nested
 * data as JSON. `null` for an empty value — an unset option says nothing.
 */
const argField = (key: string, value: unknown): ApprovalField | null => {
  if (isEmpty(value)) return null;
  const label = humaniseName(key);
  if (typeof value === "string") {
    return value.length > INLINE_MAX || value.includes("\n")
      ? { kind: "prose", label, value }
      : { kind: "text", label, value };
  }
  if (typeof value === "boolean") return { kind: "text", label, value: value ? i18n.t("chat:approvalSummary.yes") : i18n.t("chat:approvalSummary.no") };
  if (typeof value === "number") return { kind: "text", label, value: String(value) };
  if (Array.isArray(value) && value.every(isPrimitive)) {
    const joined = value.map(String).join(", ");
    return joined.length > INLINE_MAX
      ? { kind: "prose", label, value: value.map((item) => `• ${String(item)}`).join("\n") }
      : { kind: "text", label, value: joined };
  }
  let json: string;
  try {
    json = JSON.stringify(value, null, 2);
  } catch {
    json = String(value);
  }
  return { kind: "code", label, value: json, language: "json" };
};

/** Every non-empty argument, in the order the model gave them. */
export const argFields = (args: unknown): ApprovalField[] => {
  const a = asToolArgs(args);
  if (!a) {
    // A bare string argument (or one that never parsed) is still worth reading.
    return typeof args === "string" && args.trim() ? [{ kind: "prose", value: args }] : [];
  }
  return Object.entries(a)
    .map(([key, value]) => argField(key, value))
    .filter((field): field is ApprovalField => field !== null);
};

const pathField = (path: string, label = i18n.t("chat:approvalSummary.file")): ApprovalField[] =>
  path ? [{ kind: "text", label, value: path, mono: true }] : [];

/** A schedule to create or change: its times in words, then what the approval card lists. */
const scheduleSummary = (tool: string, a: ToolArgs): Omit<ApprovalSummary, "note"> => {
  const times = askedTimes(a);
  const rows = [...(times ? [{ label: i18n.t("chat:scheduleTools.when"), value: times }] : []), ...scheduleFields(tool, a)];
  return {
    title: titleFromArgs(tool, a) ?? genericApprovalTitle(),
    fields: rows.map((row) => ({ kind: row.value.includes("\n") ? ("prose" as const) : ("text" as const), ...row })),
  };
};

/** A workflow to make live, or a step of it to test: what the approval card lists. */
const workflowSummary = (tool: string, a: ToolArgs | null, description?: string): Omit<ApprovalSummary, "note"> => {
  const ask = workflowAsk(tool, a, description);
  return {
    title: ask.subject ? `${ask.verb} ${quote(ask.subject)}` : ask.verb,
    fields: [
      ...ask.facts.map((value) => ({ kind: "prose" as const, value })),
      ...ask.rows.map((row) => ({
        kind: "text" as const, label: row.group ? `${row.group} ${row.label}` : row.label, value: row.value,
      })),
      ...(ask.args ? argFields(ask.args) : []),
    ],
  };
};

/** The tools whose decision rests on something specific — and what that is. */
const PRESENTERS: Record<string, (a: ToolArgs) => Omit<ApprovalSummary, "note">> = {
  task: (a) => ({
    title: titleFromArgs("task", a) ?? i18n.t("chat:approvalSummary.handOff"),
    fields: str(a, "description")
      ? [{ kind: "markdown", value: undoDoubleEscaping(str(a, "description")) }]
      : [],
  }),
  write_file: (a) => ({
    title: titleFromArgs("write_file", a) ?? i18n.t("chat:approvalSummary.writeFile"),
    fields: [
      ...pathField(str(a, "file_path")),
      ...(str(a, "content")
        ? [
            {
              kind: "code" as const,
              label: i18n.t("chat:approvalSummary.content"),
              value: str(a, "content"),
              language: languageForPath(str(a, "file_path")),
            },
          ]
        : []),
    ],
  }),
  edit_file: (a) => ({
    title: titleFromArgs("edit_file", a) ?? i18n.t("chat:approvalSummary.editFile"),
    fields: [
      ...pathField(str(a, "file_path")),
      ...(a.replace_all === true
        ? [{ kind: "text" as const, label: i18n.t("chat:approvalSummary.scope"), value: i18n.t("chat:approvalSummary.everyOccurrence") }]
        : []),
      {
        kind: "code" as const,
        label: i18n.t("chat:approvalSummary.change"),
        value: toDiff(str(a, "old_string"), str(a, "new_string")),
        language: "diff",
      },
    ],
  }),
  // Code runs in the sandbox (plan 11): the whole command, never clipped, so
  // the approval is an informed one.
  execute: (a) => ({
    title: i18n.t("chat:approvalSummary.runShell"),
    fields: str(a, "command")
      ? [{ kind: "code", label: i18n.t("chat:approvalSummary.command"), value: str(a, "command"), language: "bash", full: true }]
      : [],
  }),
  read_file: (a) => ({
    title: isHistoryRead("read_file", a)
      ? i18n.t("chat:approvalSummary.lookBack")
      : (titleFromArgs("read_file", a) ?? i18n.t("chat:approvalSummary.readFile")),
    fields: isHistoryRead("read_file", a) ? [] : pathField(str(a, "file_path")),
  }),
  [LOOK_BACK_TOOL]: (a) => ({
    title: str(a, "words")
      ? i18n.t("chat:approvalSummary.lookBackFor", { words: quote(str(a, "words")) })
      : i18n.t("chat:approvalSummary.lookBack"),
    fields: [],
  }),
  view_image: (a) => ({
    title: titleFromArgs("view_image", a) ?? i18n.t("chat:approvalSummary.viewImage"),
    fields: pathField(str(a, "path"), i18n.t("chat:approvalSummary.image")),
  }),
  remember: (a) => ({
    title: str(a, "name")
      ? i18n.t("chat:approvalSummary.rememberNamed", { name: quote(str(a, "name")) })
      : i18n.t("chat:approvalSummary.saveMemory"),
    fields: [
      ...(str(a, "summary") ? [{ kind: "prose" as const, value: undoDoubleEscaping(str(a, "summary")) }] : []),
      ...(str(a, "content")
        ? [{ kind: "markdown" as const, value: undoDoubleEscaping(str(a, "content")) }]
        : []),
    ],
  }),
  forget: (a) => ({
    title: str(a, "name")
      ? i18n.t("chat:approvalSummary.forgetNamed", { name: quote(str(a, "name")) })
      : i18n.t("chat:approvalSummary.forgetMemory"),
    fields: [],
  }),
  search_past_conversations: (a) => ({
    title: str(a, "query")
      ? i18n.t("chat:approvalSummary.searchPastFor", { query: quote(str(a, "query")) })
      : i18n.t("chat:approvalSummary.searchPast"),
    fields: [],
  }),
  workflow_open: (a) => ({
    title: str(a, "name")
      ? i18n.t("chat:approvalSummary.editWorkflowNamed", { name: quote(str(a, "name")) })
      : i18n.t("chat:approvalSummary.editWorkflow"),
    fields: [],
  }),
  create_schedule: (a) => scheduleSummary(CREATE_SCHEDULE_TOOL, a),
  update_schedule: (a) => scheduleSummary(UPDATE_SCHEDULE_TOOL, a),
  delete_schedule: (a) => ({
    title: titleFromArgs("delete_schedule", a) ?? genericApprovalTitle(),
    // One is named in the title; several here, without their ids.
    fields: namedSchedules(a).length > 1 ? [{ kind: "prose", value: namedSchedules(a).map((item) => item.title).join("\n") }] : [],
  }),
  create_skill: (a) => {
    const files = Array.isArray(a.files)
      ? a.files
          .map((file) => str(asToolArgs(file), "path"))
          .filter(Boolean)
      : [];
    return {
      title: str(a, "name")
        ? i18n.t("chat:approvalSummary.createNamedSkill", { name: quote(str(a, "name")) })
        : i18n.t("chat:approvalSummary.createSkill"),
      fields: [
        ...(str(a, "description") ? [{ kind: "text" as const, label: i18n.t("chat:approvalSummary.purpose"), value: str(a, "description") }] : []),
        ...(str(a, "instructions")
          ? [{ kind: "markdown" as const, value: undoDoubleEscaping(str(a, "instructions")) }]
          : []),
        ...(files.length ? [{ kind: "prose" as const, label: i18n.t("chat:approvalSummary.files"), value: files.join("\n") }] : []),
      ],
    };
  },
};

/**
 * One gated tool call as a person reads it. An MCP tool (a `server/tool`
 * name, or a known `serverId`) is titled "Server · Tool".
 */
export const presentApproval = (
  action: HitlActionRequest,
  serverId?: string,
): ApprovalSummary => {
  const name = action.toolName?.trim() ?? "";
  const description = action.description?.trim();
  const note = description && !isGenericHitlDescription(description) ? description : undefined;
  const args = asToolArgs(action.args);

  let summary: Omit<ApprovalSummary, "note">;
  if (!name) {
    summary = { title: genericApprovalTitle(), fields: argFields(action.args) };
  } else if (isMcpTool(name, serverId)) {
    summary = { title: mcpToolTitle(name, serverId), fields: argFields(action.args) };
  } else if (isWorkflowAsk(name)) {
    summary = workflowSummary(name, args, description);
  } else if (args && PRESENTERS[name]) {
    summary = PRESENTERS[name](args);
  } else {
    summary = {
      title: knownToolTitle(name, args) ?? humaniseName(name),
      fields: argFields(action.args),
    };
  }
  return note ? { ...summary, note } : summary;
};

/**
 * Every action in an interrupt, presented. A payload that is not a tool
 * approval (a free-form question an agent raised) becomes one summary carrying
 * its text, so nothing is ever shown as a raw dump.
 */
export const presentInterrupt = (content: unknown): ApprovalSummary[] => {
  if (isAskUserInterrupt(content)) return [presentAskUser(content)];
  const requests = hitlActionRequests(content);
  if (requests.length) {
    return requests.map((request) => presentApproval(request));
  }
  const fallback = genericApprovalTitle();
  if (typeof content === "string") {
    return [{ title: fallback, fields: content.trim() ? [{ kind: "markdown", value: content.trim() }] : [] }];
  }
  const obj = asToolArgs(content);
  const value = obj && asToolArgs(obj.value) ? asToolArgs(obj.value) : obj;
  const question = value
    ? [value.question, value.prompt, value.message, value.text, value.description].find(
        (item): item is string => typeof item === "string" && item.trim() !== "",
      )
    : undefined;
  if (question) return [{ title: fallback, fields: [{ kind: "markdown", value: question.trim() }] }];
  return [{ title: fallback, fields: argFields(value) }];
};

/**
 * The agent's clarifying questions (`ask_user`) where a generic surface shows
 * an interrupt: "Asked: <first question>", each question (with its suggested
 * answers) as a field. The questions themselves are asked by AskUserTakeover.
 */
const presentAskUser = (content: unknown): ApprovalSummary => {
  const questions = askUserQuestions(content);
  if (!questions.length) return { title: i18n.t("chat:approvalSummary.askedQuestion"), fields: [] };
  const asked = i18n.t("chat:approvalSummary.asked", { question: clip(questions[0].question, 80) });
  return {
    title:
      questions.length > 1
        ? i18n.t("chat:approvalSummary.more", { text: asked, n: questions.length - 1 })
        : asked,
    fields: questions.map((question, index) => ({
      kind: "prose" as const,
      label:
        questions.length > 1
          ? i18n.t("chat:approvalSummary.questionN", { number: index + 1 })
          : i18n.t("chat:approvalSummary.question"),
      value: question.options.length
        ? [question.question, ...question.options.map((option) => `• ${option}`)].join("\n")
        : question.question,
    })),
  };
};

/** "Hand off to the research sub-agent (+2 more)" — the one line under "Approval required". */
export const approvalHeadline = (summaries: ApprovalSummary[]): string => {
  if (!summaries.length) return genericApprovalTitle();
  return summaries.length > 1
    ? i18n.t("chat:approvalSummary.more", { text: summaries[0].title, n: summaries.length - 1 })
    : summaries[0].title;
};

/** Whether a summary has anything to show beyond its title. */
export const hasApprovalDetail = (summary: ApprovalSummary): boolean =>
  summary.fields.length > 0 || Boolean(summary.note);

// Past either, a block starts clipped behind "Show more": the first lines are
// enough to recognise what is being approved.
const LONG_CHARS = 420;
const LONG_LINES = 8;

export const isLongField = (value: string): boolean =>
  value.length > LONG_CHARS || value.split("\n").length > LONG_LINES;
