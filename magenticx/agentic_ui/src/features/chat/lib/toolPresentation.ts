import type { BundledLanguage } from "shiki";

import { canvasDocumentTitle } from "@/shared/lib/canvasDocuments";
import { i18n } from "@/shared/lib/i18n";
import { isKnownTool, toolLabel } from "@/shared/lib/consts";
import type { SubagentRunStatus } from "@/shared/lib/types";

import {
  ARCHIVE_CONVERSATIONS_TOOL,
  conversationToolTitle,
  LIST_CONVERSATIONS_TOOL,
  parseConversationChange,
  parseConversationList,
  PIN_CONVERSATIONS_TOOL,
  RENAME_CONVERSATIONS_TOOL,
  START_CONVERSATION_TOOL,
} from "./conversationTools";
import {
  CREATE_SCHEDULE_TOOL,
  DELETE_SCHEDULE_TOOL,
  LIST_SCHEDULES_TOOL,
  parseDeletedSchedules,
  parseScheduleList,
  scheduleToolTitle,
  UPDATE_SCHEDULE_TOOL,
} from "./scheduleTools";
import { isHistoryRead, LOOK_BACK_TOOL } from "./lookBack";
import { mcpMeta, mcpToolTitle } from "./mcpToolPresentation";
import { NOTIFY_USER_TOOL, wasNotSent } from "./notifyUser";

/**
 * What a tool step says about itself in the chain of thought.
 *
 * A step used to be titled with the raw tool name (`read_file`) and to show two
 * panes — the JSON arguments and the raw result. Most of that is noise: what a
 * reader wants is "Read report.csv", and the content in its natural form. This
 * module turns a call's arguments and result into that: a title, a short meta
 * note, and the parsed shapes the step's panes render. Pure functions only — the
 * rendering lives in `message_parts/ToolCallViews.tsx`.
 *
 * Every parser is tolerant by design: a tool result is semi-trusted text that
 * may be truncated, an error, or a format a newer tool version changed. Anything
 * not recognised yields `null`, and the caller falls back to the generic view.
 */

export type ToolArgs = Record<string, unknown>;

/** `message_agent`'s `to` for the agent that started this one. */
export const PARENT_AGENT = "parent";

/** The parsed arguments as an object, or null while they stream / if malformed. */
export const asToolArgs = (args: unknown): ToolArgs | null =>
  args && typeof args === "object" && !Array.isArray(args) ? (args as ToolArgs) : null;

const str = (args: ToolArgs | null, key: string): string =>
  typeof args?.[key] === "string" ? (args[key] as string) : "";

/** Last path segment: `/conversation/input/image.png` → `image.png`. */
export const basename = (path: string): string => {
  const trimmed = path.replace(/\/+$/, "");
  const name = trimmed.slice(trimmed.lastIndexOf("/") + 1);
  return name || path || "/";
};

/** A directory shown without its leading/trailing slashes; the root stays `/`. */
const displayDir = (path: string): string => path.replace(/^\/+|\/+$/g, "") || "/";

const clip = (text: string, max = 60): string =>
  text.length > max ? `${text.slice(0, max - 1)}…` : text;

// ---------------------------------------------------------------------------
// MCP tools — titles, meta and views live in mcpToolPresentation.ts
// ---------------------------------------------------------------------------

/**
 * Whether a step is an MCP tool: a caller that knows the tool's `serverId`, a
 * legacy `server/tool` name, or a model-facing `<prefix>__tool` name (plan 46:
 * a user's server's tools reach the agent prefixed; no built-in has `__`).
 */
export const isMcpTool = (name: string, serverId?: string): boolean =>
  Boolean(serverId) || name.includes("/") || name.includes("__");

// ---------------------------------------------------------------------------
// Titles
// ---------------------------------------------------------------------------

/** The tools for the user's conversations, each titled as its approval card asks it. */
const CONVERSATION_TITLES = Object.fromEntries(
  [
    START_CONVERSATION_TOOL,
    LIST_CONVERSATIONS_TOOL,
    RENAME_CONVERSATIONS_TOOL,
    PIN_CONVERSATIONS_TOOL,
    ARCHIVE_CONVERSATIONS_TOOL,
  ].map((name) => [name, (args: ToolArgs | null) => conversationToolTitle(name, args)]),
);

/** The tools for the user's schedules, the same way. */
const SCHEDULE_TITLES = Object.fromEntries(
  [LIST_SCHEDULES_TOOL, CREATE_SCHEDULE_TOOL, UPDATE_SCHEDULE_TOOL, DELETE_SCHEDULE_TOOL].map((name) => [
    name,
    (args: ToolArgs | null) => scheduleToolTitle(name, args),
  ]),
);

/** A page of the user guide by its name: `guide/agent-tools` → "Agent tools". */
export const guidePageName = (page: string): string =>
  humaniseName(basename(page.split("#")[0].replace(/(?:\/index)?(?:\.md)?\/?$/, "")) || page);

const TITLES: Record<string, (args: ToolArgs | null) => string | null> = {
  ...CONVERSATION_TITLES,
  ...SCHEDULE_TITLES,
  read_file: (a) =>
    str(a, "file_path") ? i18n.t("chat:toolTitle.read", { name: basename(str(a, "file_path")) }) : null,
  ls: (a) => i18n.t("chat:toolTitle.list", { name: displayDir(str(a, "path") || "/") }),
  glob: (a) => (str(a, "pattern") ? i18n.t("chat:toolTitle.find", { pattern: str(a, "pattern") }) : null),
  grep: (a) => {
    const pattern = str(a, "pattern");
    if (!pattern) return null;
    const path = str(a, "path");
    return path
      ? i18n.t("chat:toolTitle.searchIn", { pattern: clip(pattern, 40), path: displayDir(path) })
      : i18n.t("chat:toolTitle.search", { pattern: clip(pattern, 40) });
  },
  write_file: (a) =>
    str(a, "file_path") ? i18n.t("chat:toolTitle.write", { name: basename(str(a, "file_path")) }) : null,
  edit_file: (a) =>
    str(a, "file_path") ? i18n.t("chat:toolTitle.edit", { name: basename(str(a, "file_path")) }) : null,
  execute: (a) => (str(a, "command") ? i18n.t("chat:toolTitle.run", { command: clip(str(a, "command")) }) : null),
  remember: (a) => (str(a, "name") ? i18n.t("chat:toolTitle.remembered", { name: str(a, "name") }) : null),
  forget: (a) => (str(a, "name") ? i18n.t("chat:toolTitle.forgot", { name: str(a, "name") }) : null),
  search_past_conversations: (a) =>
    str(a, "query") ? i18n.t("chat:toolTitle.searchedPast", { query: clip(str(a, "query"), 50) }) : null,
  // Earlier in this chat, before it was compacted.
  [LOOK_BACK_TOOL]: (a) =>
    str(a, "words")
      ? i18n.t("chat:toolTitle.lookedBackFor", { words: clip(str(a, "words"), 50) })
      : i18n.t("chat:toolTitle.lookedBack"),
  view_image: (a) => (str(a, "path") ? i18n.t("chat:toolTitle.view", { name: basename(str(a, "path")) }) : null),
  create_skill: (a) => (str(a, "name") ? i18n.t("chat:toolTitle.createdSkill", { name: str(a, "name") }) : null),
  task: (a) =>
    str(a, "subagent_type")
      ? i18n.t("chat:toolTitle.handOff", { name: subagentName(str(a, "subagent_type")) })
      : null,
  start_async_task: (a) =>
    str(a, "subagent_type")
      ? i18n.t("chat:toolTitle.startBackground", { name: subagentName(str(a, "subagent_type")) })
      : null,
  message_agent: (a) => (str(a, "to") === PARENT_AGENT ? i18n.t("chat:toolTitle.messageParent") : null),
  list_async_tasks: (a) => {
    const filter = str(a, "status_filter");
    return filter && filter !== "all" ? i18n.t("chat:toolTitle.listTasksFiltered", { filter }) : null;
  },
  web_search: (a) => (str(a, "query") ? i18n.t("chat:toolTitle.searchWeb", { query: clip(str(a, "query"), 50) }) : null),
  render_chart: (a) => (str(a, "title") ? i18n.t("chat:toolTitle.chart", { name: clip(str(a, "title"), 50) }) : null),
  present_artifact: (a) => {
    const name = str(a, "title") || basename(str(a, "path"));
    return str(a, "title") || str(a, "path") ? i18n.t("chat:toolTitle.present", { name: clip(name, 50) }) : null;
  },
  // Canvas comments (plan 44 v2): the document by its canvas title. A reply
  // names it only where the thread can be found (`replyToCommentTitle`).
  reply_to_comment: () => replyToCommentTitle(),
  list_comments: (a) => listCommentsTitle(str(a, "path"), str(a, "status")),
  add_comment: (a) =>
    str(a, "path") ? i18n.t("chat:toolTitle.commentedOn", { document: canvasDocumentTitle(str(a, "path")) }) : null,
  // The agent's own tools (plan 59); a known service's name is set where its step is drawn.
  discover_tools: (a) =>
    str(a, "source")
      ? i18n.t("chat:toolTitle.seeSource", { name: str(a, "source") })
      : str(a, "words")
        ? i18n.t("chat:toolTitle.findTools", { words: clip(str(a, "words"), 50) })
        : null,
  load_tools: (a) =>
    Array.isArray(a?.names) && a.names.length ? i18n.t("chat:toolTitle.loadTools", { count: a.names.length }) : null,
  user_guide: (a) => (str(a, "page") ? i18n.t("chat:toolTitle.readGuide", { page: guidePageName(str(a, "page")) }) : null),
  // The user's suggestions (plan 44, Phase 4.6). Args alone: worded as done;
  // a step with its state and result is titled by `reviewSuggestionsTitle`.
  review_suggestions: (a) => reviewSuggestionsTitle(a),
};

/**
 * `general-purpose` → `general-purpose`, `research_agent` → `research`: the
 * sub-agent's name as it reads inside "the … sub-agent", without a trailing
 * "agent" that would say it twice.
 */
export const subagentName = (type: string): string =>
  type
    .replace(/[_\s]+/g, " ")
    .replace(/[-\s]?(sub[-\s]?)?agent$/i, "")
    .trim() || type;

/**
 * A step's arguments from its streamed `argsText`: the TOOL_CALL_ARGS deltas
 * concatenate into the arguments' JSON (the timeline unwraps the old
 * `{"name", "args"}` delta) — the args once the JSON is complete, the raw text
 * while it still streams (read that leniently with `partialToolArgs`).
 */
export const parseToolArgs = (argsText: string): unknown => {
  const trimmed = argsText.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    return trimmed;
  }
};

/** A title built from the call's arguments, for the tools we know; else null. */
export const titleFromArgs = (name: string, args: unknown): string | null =>
  isHistoryRead(name, args) ? i18n.t("chat:toolTitle.lookedBack") : TITLES[name]?.(asToolArgs(args)) || null;

/** The title of one of our own tools: from its arguments, else its name in words. Null for any other. */
export const knownToolTitle = (name: string, args: unknown): string | null =>
  titleFromArgs(name, args) ?? (isKnownTool(name) ? toolLabel(name) : null);

/** The step's title: built from its arguments where we know the tool. */
export const toolTitle = (name: string, args: unknown, serverId?: string): string => {
  if (isMcpTool(name, serverId)) return mcpToolTitle(name, serverId);
  return knownToolTitle(name, args) ?? name;
};

/** `fetch_weather` → `Fetch weather`, `maxResults` → `Max results`. */
export const humaniseName = (name: string): string => {
  const words = name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[-_./]+/g, " ")
    .trim()
    .toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : name;
};

/** `- old` / `+ new` lines, highlighted by the diff grammar. */
export const toDiff = (oldText: string, newText: string): string =>
  [
    ...oldText.split("\n").map((line) => `- ${line}`),
    ...newText.split("\n").map((line) => `+ ${line}`),
  ].join("\n");

/** Full path (or pattern) for the title's hover text, where it was shortened. */
export const toolTitleHint = (name: string, args: unknown): string | undefined => {
  if (isHistoryRead(name, args)) return undefined;
  const a = asToolArgs(args);
  const path = str(a, "file_path") || str(a, "path");
  if (path) return path;
  if (name === "execute") return str(a, "command") || undefined;
  return undefined;
};

/**
 * Restore line breaks a model escaped twice (a literal backslash + `n` where a
 * line break belongs),
 * but only in text with no real line break — the same narrow rule the agents
 * service applies before saving (harness/tools/text_args.py), so an approval
 * preview shows exactly what will be stored. Used for prose fields only (a
 * skill's instructions, a memory's text), never for file contents.
 */
export const undoDoubleEscaping = (text: string): string => {
  if (text.includes("\n") || !text.includes("\\n")) return text;
  // split/join rather than replaceAll: the project targets ES2020.
  return text
    .split("\\r\\n")
    .join("\n")
    .split("\\n")
    .join("\n")
    .split("\\t")
    .join("\t")
    .split('\\"')
    .join('"');
};

// ---------------------------------------------------------------------------
// Result parsers
// ---------------------------------------------------------------------------

/**
 * `ls` / `glob` results are a Python list repr (`['/a', '/b']`). Returns the
 * paths, plus any trailing non-path entry (the truncation notice) as `note`.
 */
export const parsePathList = (result: string | undefined): { paths: string[]; note?: string } | null => {
  const whole = result?.trim();
  if (!whole) return null;
  // deepagents answers an empty listing with this sentence, not `[]`.
  if (whole === "No files found") return { paths: [] };
  if (!whole.startsWith("[")) return null;
  // glob appends its "the search stopped early" note after the list.
  const end = whole.lastIndexOf("]");
  if (end < 0) return null;
  const text = whole.slice(0, end + 1);
  const trailing = whole.slice(end + 1).trim();
  let items: string[] = [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) items = parsed.filter((item): item is string => typeof item === "string");
  } catch {
    const quoted = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/g;
    for (let match = quoted.exec(text); match; match = quoted.exec(text)) {
      items.push((match[1] ?? match[2]).replace(/\\(.)/g, "$1"));
    }
    if (items.length === 0 && text !== "[]") return null;
  }
  const paths = items.filter((item) => item.startsWith("/"));
  const note = items.find((item) => !item.startsWith("/")) ?? (trailing || undefined);
  return note ? { paths, note } : { paths };
};

type GrepResult =
  | { mode: "files"; files: string[] }
  | { mode: "count"; counts: { path: string; count: number }[] }
  | { mode: "content"; files: { path: string; lines: { line: string; text: string }[] }[] };

/** `grep` output in its three `output_mode`s; `null` if not recognised. */
export const parseGrep = (result: string | undefined, outputMode: unknown): GrepResult | null => {
  const text = result?.trim();
  if (!text) return null;
  if (text === "No matches found") {
    return outputMode === "content" ? { mode: "content", files: [] } : { mode: "files", files: [] };
  }
  const lines = text.split("\n");
  if (outputMode === "count") {
    const counts = lines
      .map((line) => /^(\/.*):\s*(\d+)$/.exec(line))
      .filter((m): m is RegExpExecArray => m !== null)
      .map((m) => ({ path: m[1], count: Number(m[2]) }));
    return counts.length ? { mode: "count", counts } : null;
  }
  if (outputMode === "content") {
    const files: { path: string; lines: { line: string; text: string }[] }[] = [];
    for (const line of lines) {
      const header = /^(\/.*):$/.exec(line);
      const hit = /^\s+(\d+):\s?(.*)$/.exec(line);
      if (header) files.push({ path: header[1], lines: [] });
      else if (hit && files.length) files[files.length - 1].lines.push({ line: hit[1], text: hit[2] });
    }
    return files.length ? { mode: "content", files } : null;
  }
  const files = lines.filter((line) => line.startsWith("/"));
  return files.length ? { mode: "files", files } : null;
};

/**
 * The lines a `read_file` returned, for the step's note ("lines 1–6 of 6"):
 * deepagents ≥ 0.7 opens the result with `@@ lines A-B[ of T] @@` over the
 * file's verbatim text; older results numbered each line `cat -n` style
 * (`     5\tline`, or two spaces). Null for anything else (an image, an error).
 */
export const parseReadRange = (
  result: string | undefined,
): { first: number; last: number; total?: number } | null => {
  if (!result) return null;
  const head = /^\s*@@ lines (\d+)-(\d+)(?: of (\d+))?/m.exec(result);
  if (head) {
    const range = { first: Number(head[1]), last: Number(head[2]) };
    return head[3] ? { ...range, total: Number(head[3]) } : range;
  }
  const numbers = result
    .split("\n")
    .map((line) => /^\s*(\d+)(?:\t| {2})/.exec(line)?.[1])
    .filter((num): num is string => Boolean(num));
  return numbers.length ? { first: Number(numbers[0]), last: Number(numbers[numbers.length - 1]) } : null;
};

/**
 * `execute` output with its trailing `[Command … with exit code N]` split off.
 * deepagents puts `[Output was truncated due to size limits]` after that line
 * when it cut the output, so the note is split off first (`truncated`).
 */
export const parseCommandOutput = (
  result: string | undefined,
): { output: string; exitCode?: number; truncated?: boolean } | null => {
  if (result === undefined) return null;
  const cut = /\n?\[Output was truncated due to size limits\]\s*$/.exec(result);
  const text = cut ? result.slice(0, cut.index) : result;
  const flag = cut ? { truncated: true } : {};
  const match = /\n?\[Command (?:succeeded|failed) with exit code (-?\d+)\]\s*$/.exec(text);
  if (!match) return { output: text, ...flag };
  return { output: text.slice(0, match.index), exitCode: Number(match[1]), ...flag };
};

/**
 * A sandbox run's output split into its streams: the agents service writes
 * stdout first, then `[stderr]` and the error stream, then any notes (files
 * written, a kill reason). Either part may be empty.
 */
export const splitCommandStreams = (output: string): { stdout: string; stderr: string } => {
  const marker = /(^|\n)\[stderr\]\n/.exec(output);
  if (!marker) return { stdout: output, stderr: "" };
  return {
    stdout: output.slice(0, marker.index),
    stderr: output.slice(marker.index + marker[0].length),
  };
};

type PastChatHit = { header: string; snippet: string };

/** `search_past_conversations` lines: `- [Title · User · created 2026-09-01] text`. */
export const parsePastChats = (result: string | undefined): PastChatHit[] | null => {
  if (!result) return null;
  if (result.trim() === "No relevant past messages found.") return [];
  const hits = result
    .split("\n")
    .map((line) => /^- \[([^\]]*)\]\s?(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ header: m[1], snippet: m[2] }));
  return hits.length ? hits : null;
};

/**
 * Whether a write-style tool's result is its routine success message — the
 * title already says it, so only anything else (a failure explained in prose)
 * is worth showing.
 */
const SUCCESS_PREFIXES: Record<string, string[]> = {
  write_file: ["Updated file "],
  edit_file: ["Successfully replaced "],
  remember: ["Saved memory "],
  forget: ["Forgot memory "],
  create_skill: ["Created skill "],
  cancel_async_task: ["Cancelled async subagent task"],
};

export const isRoutineSuccess = (name: string, result: string | undefined): boolean => {
  const text = result?.trim() ?? "";
  if (name === "create_skill" && text.includes("could not enable it")) return false;
  return (SUCCESS_PREFIXES[name] ?? []).some((prefix) => text.startsWith(prefix));
};

// ---------------------------------------------------------------------------
// Canvas comments (plan 44 v2): reply_to_comment / add_comment
// ---------------------------------------------------------------------------

/** The agent's comment tools, which render as comment cards rather than JSON. */
export const isCommentTool = (name: string): boolean =>
  name === "reply_to_comment" || name === "add_comment";

/** "Replied to a comment", plus the document's title when the thread is known. */
export const replyToCommentTitle = (path?: string | null): string =>
  path
    ? i18n.t("chat:toolTitle.repliedOn", { document: canvasDocumentTitle(path) })
    : i18n.t("chat:toolTitle.replied");

type CommentToolOutcome = { ok: true } | { ok: false; reason: string };

/**
 * A comment tool's result: its routine success sentence, or the `Could not …`
 * refusal the agents service writes (harness/tools/canvas_comments/tool.py).
 * Null for anything else — the view shows that text as a plain note.
 */
export const parseCommentToolResult = (result: string | undefined): CommentToolOutcome | null => {
  const text = result?.trim();
  if (!text) return null;
  if (/^Could not (reply|comment)\b/.test(text)) return { ok: false, reason: text };
  if (text.startsWith("Replied in the thread") || text.startsWith("Added the comment")) {
    return { ok: true };
  }
  return null;
};

// ---------------------------------------------------------------------------
// The user's pending suggestions (plan 44, Phase 4.6): review_suggestions
// ---------------------------------------------------------------------------

/** The agent's accept / reject of the user's suggestion set, which renders as its outcome rather than JSON. */
export const REVIEW_SUGGESTIONS_TOOL = "review_suggestions";

/**
 * A `review_suggestions` result: its success sentence, or the `Could not …`
 * refusal the agents service writes (harness/tools/canvas_suggestions/tool.py).
 * Null for anything else — the view shows that text as a plain note.
 */
export const parseSuggestionReviewResult = (result: string | undefined): CommentToolOutcome | null => {
  const text = result?.trim();
  if (!text) return null;
  if (/^Could not (apply|reject|review) the suggestions:/.test(text)) return { ok: false, reason: text };
  if (text.startsWith("Applied the user's suggestions") || text.startsWith("Rejected the user's suggestions")) {
    return { ok: true };
  }
  return null;
};

/**
 * The step's title: "Reviewing your suggestions…" while it runs, then
 * "Applied your suggestions on brief" / "Rejected your suggestions on brief",
 * or "Could not apply your suggestions on brief" when it was refused. Without
 * a `step` (only the arguments known) it is worded as done.
 */
export const reviewSuggestionsTitle = (
  args: unknown,
  step?: { state: string; result?: string },
): string => {
  const a = asToolArgs(args);
  const decision = str(a, "decision");
  const path = str(a, "path");
  const settled = !step || step.state === "output-available" || step.state === "output-error";
  if (!settled || (decision !== "accept" && decision !== "reject")) return i18n.t("chat:toolTitle.reviewing");
  const document = path ? canvasDocumentTitle(path) : "";
  const refused =
    step?.state === "output-error" || parseSuggestionReviewResult(step?.result)?.ok === false;
  if (refused) {
    if (decision === "accept") {
      return document ? i18n.t("chat:toolTitle.applyFailedOn", { document }) : i18n.t("chat:toolTitle.applyFailed");
    }
    return document ? i18n.t("chat:toolTitle.rejectFailedOn", { document }) : i18n.t("chat:toolTitle.rejectFailed");
  }
  if (decision === "accept") {
    return document ? i18n.t("chat:toolTitle.appliedOn", { document }) : i18n.t("chat:toolTitle.applied");
  }
  return document ? i18n.t("chat:toolTitle.rejectedOn", { document }) : i18n.t("chat:toolTitle.rejected");
};

// The one read, list_comments. Its result is the plain-text listing whose
// format is stated once, in the agents service's
// harness/tools/canvas_comments/listing.py (module docstring); this parser
// follows it and returns null for anything it does not recognise.

export const LIST_COMMENTS_TOOL = "list_comments";

type CommentListStatus = "open" | "resolved" | "all";

const listStatus = (value: string): CommentListStatus =>
  value === "resolved" || value === "all" ? value : "open";

/** "Read the comments on brief", plus " · resolved" / " · all" when it was not the open ones. */
const listCommentsTitle = (path?: string | null, status?: string | null): string => {
  const which = listStatus(status ?? "");
  const base = path
    ? i18n.t("chat:toolTitle.readCommentsOn", { document: canvasDocumentTitle(path) })
    : i18n.t("chat:toolTitle.readComments");
  return which === "open"
    ? base
    : i18n.t("chat:toolTitle.withStatus", { base, status: i18n.t(`chat:toolTitle.commentStatus.${which}`) });
};

export type ListedCommentThread = {
  /** The document the thread is on. */
  path: string;
  resolved: boolean;
  quote: string;
  /** Who wrote the first comment: the user, or the agent. */
  author: "user" | "agent";
  /** The first comment, on one line as the listing gives it. */
  body: string;
};

type CommentListing = {
  status: CommentListStatus;
  shown: number;
  total: number;
  threads: ListedCommentThread[];
};

const LISTING_HEADER = /^Canvas comments — (open|resolved|all) threads: showing (\d+) of (\d+)\.$/;
const LISTING_DOCUMENT = /^- `[^`]*` — (.+)$/;
const LISTING_THREAD = /^\[thread [^\]]*\] \[(open|resolved(?: by (?:user|you))?)\] «(.*?)» — (user|you): (.*)$/;

/** The listing escapes `<canvas_` in the user's text (fence_safe); show it as written. */
const unfence = (text: string): string => text.replace(/&lt;(\/?)canvas_/g, "<$1canvas_");

/** A `list_comments` result, or null when it is not the listing (a refusal, a changed format). */
export const parseCommentListing = (result: string | undefined): CommentListing | null => {
  const lines = (result ?? "").trim().split("\n");
  const head = LISTING_HEADER.exec(lines[0] ?? "");
  if (!head) return null;
  const threads: ListedCommentThread[] = [];
  let path = "";
  for (const line of lines.slice(1)) {
    const document = LISTING_DOCUMENT.exec(line);
    if (document) {
      path = document[1];
      continue;
    }
    const thread = LISTING_THREAD.exec(line);
    if (!thread) continue;
    threads.push({
      path,
      resolved: thread[1] !== "open",
      quote: unfence(thread[2]),
      author: thread[3] === "you" ? "agent" : "user",
      body: unfence(thread[4]),
    });
  }
  return { status: listStatus(head[1]), shown: Number(head[2]), total: Number(head[3]), threads };
};

/** "3 open threads", "1 resolved thread", "5 threads", "4 of 30 threads", "No open threads". */
export const commentListingSummary = (listing: CommentListing): string => {
  const status = listing.status;
  if (listing.total === 0) return i18n.t(`chat:commentListing.none.${status}`);
  return listing.shown < listing.total
    ? i18n.t(`chat:commentListing.partial.${status}`, { count: listing.total, shown: listing.shown })
    : i18n.t(`chat:commentListing.count.${status}`, { count: listing.total });
};

/** A `list_comments` refusal (`Could not list comments: …`), or null. */
export const commentListingRefusal = (result: string | undefined): string | null => {
  const text = result?.trim() ?? "";
  return text.startsWith("Could not list comments") ? text : null;
};

/** A passage on one line, for a muted «…» quote under the title. */
export const oneLinePassage = (text: string): string => text.replace(/\s+/g, " ").trim();

// ---------------------------------------------------------------------------
// Background tasks (plan 41): deepagents' check / list results
// ---------------------------------------------------------------------------

/** A task status as deepagents reports it, in the sub-agent cards' vocabulary. */
const asyncTaskRunStatus = (status: string): SubagentRunStatus | null => {
  switch (status) {
    case "pending":
      return "pending";
    case "running":
      return "running";
    case "waiting_children":
      return "waiting_children";
    case "waiting_parent":
      return "waiting_parent";
    case "waiting":
      return "awaiting_approval";
    case "success":
      return "done";
    case "error":
    case "timeout":
      return "failed";
    case "cancelled":
    case "interrupted":
      return "cancelled";
    default:
      return null;
  }
};

type TaskCheck = {
  status: SubagentRunStatus;
  answer?: string;
  error?: string;
  note?: string;
};

/**
 * `check_async_task`'s result: JSON `{status, result?, error?, note?}` (its
 * answer's text inlined as `result` when it has no media). Null when it is not
 * that shape — the step then shows the raw result.
 */
export const parseTaskCheck = (result: string | undefined): TaskCheck | null => {
  if (!result) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(result);
  } catch {
    return null;
  }
  const body = asToolArgs(parsed);
  const status = body && typeof body.status === "string" ? asyncTaskRunStatus(body.status) : null;
  if (!body || !status) return null;
  const textOf = (key: string) => (typeof body[key] === "string" && body[key] ? (body[key] as string) : undefined);
  return { status, answer: textOf("result"), error: textOf("error"), note: textOf("note") };
};

type TaskListEntry = { taskId: string; agent: string; status: SubagentRunStatus };

const TASK_LIST_LINE = /^- task_id:\s*(\S+)\s+agent:\s*(\S+)\s+status:\s*(\S+)\s*$/;

/**
 * `list_async_tasks`'s result: `N tracked task(s):` then one
 * `- task_id: …  agent: …  status: …` line per task, or the "none" sentence
 * (an empty list). Null when it is neither.
 */
export const parseTaskList = (result: string | undefined): TaskListEntry[] | null => {
  const text = result?.trim();
  if (!text) return null;
  if (text.startsWith("No async subagent tasks")) return [];
  const [head, ...lines] = text.split("\n");
  if (!/tracked task/.test(head)) return null;
  const entries: TaskListEntry[] = [];
  for (const line of lines) {
    const match = TASK_LIST_LINE.exec(line.trim());
    const status = match ? asyncTaskRunStatus(match[3]) : null;
    if (!match || !status) return null;
    entries.push({ taskId: match[1], agent: match[2], status });
  }
  return entries;
};

// ---------------------------------------------------------------------------
// Meta (the muted note after the title)
// ---------------------------------------------------------------------------

/** Short facts for the title row: line range, match counts, replacements. */
export const toolMeta = (
  name: string,
  args: unknown,
  result: string | undefined,
  serverId?: string,
): string | undefined => {
  const a = asToolArgs(args);
  if (isMcpTool(name, serverId)) return mcpMeta(a);
  if (isHistoryRead(name, args)) return undefined;
  switch (name) {
    case "read_file": {
      const range = parseReadRange(result);
      if (!range) return undefined;
      return range.total !== undefined && range.total !== range.last
        ? i18n.t("chat:toolMeta.linesRangeOf", { first: range.first, last: range.last, total: range.total })
        : i18n.t("chat:toolMeta.linesRange", { first: range.first, last: range.last });
    }
    case "ls": {
      const list = parsePathList(result);
      if (!list) return undefined;
      return list.paths.length
        ? i18n.t("chat:toolMeta.items", { count: list.paths.length })
        : i18n.t("chat:toolMeta.empty");
    }
    case "glob": {
      const list = parsePathList(result);
      if (!list) return undefined;
      return list.paths.length
        ? i18n.t("chat:toolMeta.files", { count: list.paths.length })
        : i18n.t("chat:toolMeta.none");
    }
    case "grep": {
      const grep = parseGrep(result, a?.output_mode);
      if (!grep) return undefined;
      if (grep.mode === "files") return i18n.t("chat:toolMeta.files", { count: grep.files.length });
      if (grep.mode === "count") {
        return i18n.t("chat:toolMeta.matches", { count: grep.counts.reduce((n, c) => n + c.count, 0) });
      }
      return i18n.t("chat:toolMeta.matches", { count: grep.files.reduce((n, f) => n + f.lines.length, 0) });
    }
    case "edit_file":
      return a?.replace_all === true ? i18n.t("chat:toolMeta.allOccurrences") : undefined;
    // The command panel's footer says how it ended; the row keeps only its time.
    case "execute":
      return undefined;
    case "search_past_conversations": {
      const hits = parsePastChats(result);
      return hits ? i18n.t("chat:toolMeta.matches", { count: hits.length }) : undefined;
    }
    case LIST_CONVERSATIONS_TOOL: {
      const list = parseConversationList(result);
      return list ? i18n.t("chat:toolMeta.items", { count: list.total }) : undefined;
    }
    // Said only when some were left alone: the title already counts them all.
    case RENAME_CONVERSATIONS_TOOL:
    case PIN_CONVERSATIONS_TOOL:
    case ARCHIVE_CONVERSATIONS_TOOL: {
      const change = parseConversationChange(result);
      return change?.skipped.length
        ? i18n.t("chat:conversationTools.doneOf", { done: change.done.length, total: change.done.length + change.skipped.length })
        : undefined;
    }
    case LIST_SCHEDULES_TOOL: {
      const list = parseScheduleList(result);
      return list ? i18n.t("chat:toolMeta.items", { count: list.length }) : undefined;
    }
    case DELETE_SCHEDULE_TOOL: {
      const outcome = parseDeletedSchedules(result);
      return outcome?.skipped.length
        ? i18n.t("chat:conversationTools.doneOf", { done: outcome.done.length, total: outcome.done.length + outcome.skipped.length })
        : undefined;
    }
    // The task's status shows once, as the icon beside its name.
    case "check_async_task":
      return undefined;
    case "list_async_tasks": {
      const list = parseTaskList(result);
      return list ? i18n.t("chat:toolMeta.tasks", { count: list.length }) : undefined;
    }
    case NOTIFY_USER_TOOL:
      return wasNotSent(result) ? i18n.t("chat:toolMeta.notSent") : undefined;
    case "reply_to_comment":
    case "add_comment":
      return parseCommentToolResult(result)?.ok === false ? i18n.t("chat:toolMeta.notPosted") : undefined;
    case LIST_COMMENTS_TOOL:
      return commentListingRefusal(result) ? i18n.t("chat:toolMeta.notRead") : undefined;
    case "view_image": {
      const region = asToolArgs(a?.region);
      return region && typeof region.width === "number" && typeof region.height === "number"
        ? i18n.t("chat:toolMeta.region", { width: region.width, height: region.height })
        : undefined;
    }
    default:
      return undefined;
  }
};

// ---------------------------------------------------------------------------
// Syntax highlighting by file extension
// ---------------------------------------------------------------------------

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  py: "python",
  ts: "typescript",
  tsx: "tsx",
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  json: "json",
  md: "markdown",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sh: "bash",
  bash: "bash",
  sql: "sql",
  html: "html",
  css: "css",
  csv: "csv",
  xml: "xml",
  dockerfile: "dockerfile",
};

/** Highlighter language for a path; unknown types render as plain text. */
export const languageForPath = (path: string): BundledLanguage => {
  const name = basename(path).toLowerCase();
  const ext = name === "dockerfile" ? "dockerfile" : name.slice(name.lastIndexOf(".") + 1);
  // CodeBlock falls back to plain text for anything its highlighter lacks.
  return (LANGUAGE_BY_EXTENSION[ext] ?? "text") as BundledLanguage;
};
