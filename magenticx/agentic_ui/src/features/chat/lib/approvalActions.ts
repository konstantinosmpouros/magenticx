import {
  Activity,
  BookOpen,
  Bot,
  Brain,
  CircleStop,
  FileSearch,
  FolderOpen,
  Globe,
  Image,
  ListChecks,
  Map as MapIcon,
  MessageSquareText,
  Pencil,
  Plug,
  ScanSearch,
  Search,
  Send,
  Sparkles,
  SquareTerminal,
  Trash2,
  Workflow,
  Wrench,
  type LucideIcon,
} from "lucide-react";

import {
  hitlActionRequests,
  isGenericHitlDescription,
  type HitlActionRequest,
} from "@/features/inference/hitl";
import { toolIconFor } from "@/shared/lib/consts";
import { i18n } from "@/shared/lib/i18n";
import { formatBytes } from "@/shared/lib/i18n/format";
import type { HitlActionDecision } from "@/shared/lib/types";

import type { McpToolOrigin, McpToolOriginOf } from "./mcpToolDirectory";
import {
  ARCHIVE_CONVERSATIONS_TOOL,
  conversationAsk,
  LIST_CONVERSATIONS_TOOL,
  namedConversations,
  PIN_CONVERSATIONS_TOOL,
  RENAME_CONVERSATIONS_TOOL,
  START_CONVERSATION_TOOL,
} from "./conversationTools";
import { mcpServerTitle } from "./mcpToolPresentation";
import {
  asToolArgs,
  basename,
  humaniseName,
  languageForPath,
  subagentName,
  knownToolTitle,
  PARENT_AGENT,
  type ToolArgs,
  undoDoubleEscaping,
} from "./toolPresentation";

/**
 * The approval card's view of one gated tool call (`ApprovalCard`: the input-bar
 * takeover and a sub-agent task's card alike): what is asked as one sentence (a verb and the thing it
 * acts on), a line of short facts, and only the one detail worth reading
 * before deciding — the file, the diff, the command, the brief. Pure data; the
 * card only renders it (`approval_parts/`).
 *
 * The tile's tone says how far a call reaches (reading stays neutral, running
 * code is amber, what cannot be undone is red), so the card needs no label for
 * it. `approvalPresentation.ts` stays the summary used by the approval's record
 * in the chain of thought and by the history line.
 */

export type ApprovalTone = "neutral" | "info" | "warning" | "danger";

export type ApprovalDetail =
  /** A file's content, highlighted, with line numbers. */
  | { kind: "code"; code: string; language: string }
  /** An edit: the lines it removes, then the lines it adds. */
  | { kind: "diff"; before: string; after: string }
  /** A command to run: shown whole, never clipped. */
  | { kind: "terminal"; command: string }
  /** Prose the model wrote (a brief, a memory, instructions). */
  | { kind: "markdown"; text: string }
  /** The pages a call reads. */
  | { kind: "urls"; urls: string[] }
  /** Any other call's arguments, label by value. */
  | { kind: "fields"; fields: { label: string; value: string; mono?: boolean }[] };

export type ApprovalAction = {
  /** The tool's name as the agent called it. */
  tool: string;
  icon: LucideIcon;
  tone: ApprovalTone;
  /** The ask as an imperative: "Search the web for", "Run a command". */
  verb: string;
  /** What it acts on, set apart: a query (quoted), a path or pattern (mono). */
  subject?: { text: string; style: "quote" | "mono" | "plain" };
  /** Short facts joined with dots: "via Tavily", "5 results", "16 lines". */
  meta: string[];
  detail?: ApprovalDetail;
  /** Lines added / removed, for a file change. */
  stats?: { add: number; del: number };
  /** A description the agent wrote for this gate — never the middleware's default. */
  note?: string;
  /** The MCP server the tool belongs to: its logo or site icon fills the tile. */
  server?: { name: string; logo: string | null; site: string | null };
};

type Presented = Omit<ApprovalAction, "tool" | "note">;

const str = (args: ToolArgs, key: string): string =>
  typeof args[key] === "string" ? (args[key] as string) : "";

const num = (args: ToolArgs, key: string): number | null =>
  typeof args[key] === "number" && Number.isFinite(args[key]) ? (args[key] as number) : null;

/** Lines in a text; a file's final newline ends its last line, it does not start one. */
const lineCount = (text: string): number => (text ? text.replace(/\n$/, "").split("\n").length : 0);

const shortId = (id: string): string => (id ? i18n.t("chat:approvalAction.taskId", { id: id.slice(0, 8) }) : "");

/** `https://www.docs.tavily.com/x` → `docs.tavily.com`; anything unparsable as written. */
const hostOf = (url: string): string => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** A file's kind as people name it: "Markdown", "Python"; plain text otherwise. */
const LANGUAGE_NAMES: Record<string, string> = {
  markdown: "Markdown",
  python: "Python",
  typescript: "TypeScript",
  tsx: "TSX",
  javascript: "JavaScript",
  jsx: "JSX",
  json: "JSON",
  csv: "CSV",
  bash: "Shell",
  shellscript: "Shell",
  yaml: "YAML",
  html: "HTML",
  css: "CSS",
  sql: "SQL",
  xml: "XML",
  toml: "TOML",
  dockerfile: "Dockerfile",
};
const languageName = (language: string): string =>
  LANGUAGE_NAMES[language] ?? (language === "text" ? i18n.t("chat:approvalAction.textFile") : humaniseName(language));

/**
 * One argument as a short line of text: strings as written, a list of plain
 * values as comma text ("ops, security"), any other list as JSON.
 */
const fieldValue = (value: unknown): { value: string; mono: boolean } | null => {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value.trim() ? { value, mono: false } : null;
  if (typeof value === "number" || typeof value === "boolean") return { value: String(value), mono: true };
  if (Array.isArray(value) && value.length === 0) return null;
  if (Array.isArray(value) && value.every((item) => ["string", "number", "boolean"].includes(typeof item))) {
    return { value: value.map(String).join(", "), mono: false };
  }
  if (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0) return null;
  try {
    return { value: JSON.stringify(value), mono: true };
  } catch {
    return { value: String(value), mono: true };
  }
};

type ArgRow = { path: string[]; value: string; mono: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The names a request's own envelope goes by: "Body · Subject" says no more than "Subject". */
const ENVELOPE = /^(body|message)$/i;
/** The names that only say "the value": `{ emailAddress: { address } }` under "To" is just "To". */
const PLAIN_VALUE = /^(address|email|emailAddress|value|text|content|date|dateTime)$/i;
const ENCODED_NAME = /^(content|contentBytes|data|bytes|base64|blob)$/i;
const ENCODED = /^[A-Za-z0-9+/_-]{64,}={0,2}$/;
/** Past this, or over several lines, a value inside a list is read on its own, not on its item's line. */
const LONG_ITEM_CHARS = 160;

/** The size of a file sent as base64, or null for anything a person can read. */
const encodedBytes = (name: string | undefined, value: unknown): number | null => {
  if (typeof value !== "string" || !name || !ENCODED_NAME.test(name)) return null;
  const packed = value.replace(/\s+/g, "");
  return ENCODED.test(packed) && !/^[0-9a-f]+$/i.test(packed) ? Math.floor((packed.replace(/=+$/, "").length * 3) / 4) : null;
};

/** One item of a list on one line: its texts as they are, anything else with its name ("maria@example.com, Optional: true"). */
const itemLine = (rows: ArgRow[]): string =>
  rows.map((row) => (row.mono && row.path.length ? `${humaniseName(row.path[row.path.length - 1])}: ${row.value}` : row.value)).join(", ");

/**
 * A list of objects: a line for each item. An item with a long text in it (the
 * files of a commit) gets a row of its own, since that text is what is approved.
 */
const listRows = (path: string[], items: Record<string, unknown>[]): ArgRow[] => {
  const parsed = items.map((item) => argRows([], item));
  const long = (row: ArgRow) => row.value.length > LONG_ITEM_CHARS || row.value.includes("\n");
  if (!parsed.some((rows) => rows.some(long))) {
    const separator = parsed.every((rows) => rows.length === 1) ? ", " : "\n";
    return [{ path, value: parsed.map(itemLine).join(separator), mono: false }];
  }
  return parsed.map((rows, index) => ({
    path: [...path, String(index + 1)],
    value: [itemLine(rows.filter((row) => !long(row))), ...rows.filter(long).map((row) => row.value)].filter(Boolean).join("\n"),
    mono: true,
  }));
};

/**
 * An argument as rows, one for each value inside it: an email arrives as one
 * nested object, and its subject, text and recipients are what is decided on.
 * Nothing inside is left out: an empty value there can mean "clear this", so it
 * is shown as written, and a file sent as base64 by its size.
 */
const argRows = (path: string[], value: unknown): ArgRow[] => {
  if (isRecord(value) && Object.keys(value).length) {
    return Object.entries(value).flatMap(([key, item]) => argRows([...path, key], item));
  }
  if (Array.isArray(value) && value.length && value.every(isRecord)) return listRows(path, value);
  const bytes = encodedBytes(path[path.length - 1], value);
  if (bytes !== null) {
    return [{ path, value: i18n.t("chat:approvalAction.fileData", { size: formatBytes(bytes) }), mono: false }];
  }
  const field = fieldValue(value);
  if (field) return [{ path, ...field }];
  return path.length > 1 ? [{ path, value: JSON.stringify(value) ?? "", mono: true }] : [];
};

/** Where a value is, without the names that say nothing: "Subject", "To recipients", "Start · Time zone". */
const rowLabel = (path: string[]): string => {
  let names = path;
  while (names.length > 1 && ENVELOPE.test(names[0])) names = names.slice(1);
  while (names.length > 1 && PLAIN_VALUE.test(names[names.length - 1])) names = names.slice(0, -1);
  return names.map(humaniseName).join(" · ");
};

/** Every non-empty argument as a field, in the order the model gave them. */
const argsDetail = (args: unknown): ApprovalDetail | undefined => {
  const a = asToolArgs(args);
  if (!a) {
    return typeof args === "string" && args.trim() ? { kind: "markdown", text: args.trim() } : undefined;
  }
  const rows = Object.entries(a).flatMap(([key, value]) => argRows([key], value));
  const labels = rows.map((row) => rowLabel(row.path));
  const fields = rows.map(({ path, value, mono }, index) => ({
    // Two rows with one short name say the whole way to each.
    label: labels.indexOf(labels[index]) === labels.lastIndexOf(labels[index]) ? labels[index] : path.map(humaniseName).join(" · "),
    value,
    mono,
  }));
  return fields.length ? { kind: "fields", fields } : undefined;
};

const markdown = (text: string): ApprovalDetail | undefined =>
  text.trim() ? { kind: "markdown", text: undoDoubleEscaping(text.trim()) } : undefined;

// ---------------------------------------------------------------------------
// Built-in tools
// ---------------------------------------------------------------------------

/**
 * A call about the user's conversations: one is named in the ask itself, several
 * are listed under it. A rename shows each old title beside its new one.
 */
const conversationPresented = (tool: string, args: ToolArgs): Presented => {
  const { verb, subject } = conversationAsk(tool, args);
  const named = namedConversations(args);
  const plain = (title: string) => title.replace(/\s+/g, " ").replace(/([\\`*_[\]<>#|~$])/g, "\\$1");
  const lines =
    named.length > 1 || named.some((item) => item.newTitle)
      ? named.map((item) => `- ${plain(item.title)}${item.newTitle ? ` → **${plain(item.newTitle)}**` : ""}`)
      : [];
  return {
    icon: toolIconFor(tool, args) ?? MessageSquareText,
    tone: "neutral",
    verb,
    subject: subject ? { text: subject, style: "quote" } : undefined,
    meta: [],
    detail: lines.length ? { kind: "markdown", text: lines.join("\n") } : undefined,
  };
};

const BUILT_IN: Record<string, (a: ToolArgs) => Presented> = {
  write_file: (a) => {
    const path = str(a, "file_path");
    const content = str(a, "content");
    const language = languageForPath(path);
    const lines = lineCount(content);
    return {
      icon: Pencil,
      tone: "neutral",
      // Worded as its step is ("Write rotation.md"); the full path is the step's hover.
      verb: path ? i18n.t("chat:approvalAction.write") : i18n.t("chat:approvalAction.writeFile"),
      subject: path ? { text: basename(path), style: "plain" } : undefined,
      meta: [languageName(language), i18n.t("chat:approvalAction.lines", { count: lines })],
      stats: { add: lines, del: 0 },
      detail: content ? { kind: "code", code: content, language } : undefined,
    };
  },
  edit_file: (a) => {
    const path = str(a, "file_path");
    const before = str(a, "old_string");
    const after = str(a, "new_string");
    return {
      icon: Pencil,
      tone: "neutral",
      verb: path ? i18n.t("chat:approvalAction.edit") : i18n.t("chat:approvalAction.editFile"),
      subject: path ? { text: path, style: "mono" } : undefined,
      meta: [a.replace_all === true ? i18n.t("chat:approvalAction.everyOccurrence") : i18n.t("chat:approvalAction.oneChange")],
      stats: { add: lineCount(after), del: lineCount(before) },
      detail: before || after ? { kind: "diff", before, after } : undefined,
    };
  },
  read_file: (a) => {
    const offset = num(a, "offset");
    const limit = num(a, "limit");
    return {
      icon: BookOpen,
      tone: "neutral",
      verb: i18n.t("chat:approvalAction.read"),
      subject: { text: str(a, "file_path") || i18n.t("chat:approvalAction.aFile"), style: str(a, "file_path") ? "mono" : "plain" },
      meta: [
        offset ? i18n.t("chat:approvalAction.fromLine", { line: offset }) : "",
        limit ? i18n.t("chat:approvalAction.lines", { count: limit }) : "",
      ].filter(Boolean),
    };
  },
  ls: (a) => ({
    icon: FolderOpen,
    tone: "neutral",
    verb: i18n.t("chat:approvalAction.listFolder"),
    subject: { text: str(a, "path") || "/", style: "mono" },
    meta: [],
  }),
  glob: (a) => ({
    icon: Search,
    tone: "neutral",
    verb: i18n.t("chat:approvalAction.findFiles"),
    subject: { text: str(a, "pattern"), style: "mono" },
    meta: [str(a, "path") ? i18n.t("chat:approvalAction.inPath", { path: str(a, "path") }) : ""].filter(Boolean),
  }),
  grep: (a) => ({
    icon: Search,
    tone: "neutral",
    verb: i18n.t("chat:approvalAction.searchFiles"),
    subject: { text: str(a, "pattern"), style: "mono" },
    meta: [str(a, "path") ? i18n.t("chat:approvalAction.inPath", { path: str(a, "path") }) : "", str(a, "glob")].filter(Boolean),
  }),
  view_image: (a) => ({
    icon: Image,
    tone: "neutral",
    verb: i18n.t("chat:approvalAction.lookImage"),
    subject: str(a, "path") ? { text: str(a, "path"), style: "mono" } : undefined,
    meta: [],
  }),
  // Code runs in the sandbox (plan 11): the whole command, never clipped, so
  // the approval is an informed one.
  execute: (a) => ({
    icon: SquareTerminal,
    tone: "warning",
    verb: i18n.t("chat:approvalAction.runCommand"),
    // The box has no network (`--network none`, docs/flows/sandboxed-execution.md).
    meta: [i18n.t("chat:approvalAction.inSandbox"), i18n.t("chat:approvalAction.noNetwork")],
    detail: str(a, "command") ? { kind: "terminal", command: str(a, "command") } : undefined,
  }),
  task: (a) => ({
    icon: Bot,
    tone: "info",
    verb: i18n.t("chat:approvalAction.handOff", {
      name: subagentName(str(a, "subagent_type") || "general-purpose"),
    }),
    meta: [],
    detail: markdown(str(a, "description")),
  }),
  start_async_task: (a) => ({
    icon: Bot,
    tone: "info",
    verb: i18n.t("chat:approvalAction.startSubagent", {
      name: subagentName(str(a, "subagent_type") || "general-purpose"),
    }),
    meta: [i18n.t("chat:approvalAction.inBackground")],
    detail: markdown(str(a, "description")),
  }),
  message_agent: (a) => ({
    icon: Send,
    tone: "info",
    verb: i18n.t(
      str(a, "to") === PARENT_AGENT ? "chat:approvalAction.messageParent" : "chat:approvalAction.messageSubagent",
    ),
    meta: [str(a, "to") === PARENT_AGENT ? "" : shortId(str(a, "to"))].filter(Boolean),
    detail: markdown(str(a, "message")),
  }),
  check_session: (a) => ({
    icon: ScanSearch,
    tone: "neutral",
    verb: i18n.t("chat:approvalAction.checkSession"),
    meta: [shortId(str(a, "task_id"))].filter(Boolean),
  }),
  update_async_task: (a) => ({
    icon: Bot,
    tone: "info",
    verb: i18n.t("chat:approvalAction.sendInstructions"),
    meta: [shortId(str(a, "task_id"))].filter(Boolean),
    detail: markdown(str(a, "message")),
  }),
  check_async_task: (a) => ({
    icon: Activity,
    tone: "neutral",
    verb: i18n.t("chat:approvalAction.checkSubagent"),
    meta: [shortId(str(a, "task_id"))].filter(Boolean),
  }),
  list_async_tasks: () => ({
    icon: ListChecks,
    tone: "neutral",
    verb: i18n.t("chat:approvalAction.listSubagents"),
    meta: [],
  }),
  cancel_async_task: (a) => ({
    icon: CircleStop,
    tone: "danger",
    verb: i18n.t("chat:approvalAction.stopSubagent"),
    meta: [shortId(str(a, "task_id")), i18n.t("chat:approvalAction.workKept")].filter(Boolean),
  }),
  remember: (a) => ({
    icon: Brain,
    tone: "neutral",
    verb: str(a, "name") ? i18n.t("chat:approvalAction.remember") : i18n.t("chat:approvalAction.saveMemory"),
    subject: str(a, "name") ? { text: str(a, "name"), style: "quote" } : undefined,
    meta: [i18n.t("chat:approvalAction.futureChats")],
    detail: markdown(str(a, "content")),
  }),
  forget: (a) => ({
    icon: Trash2,
    tone: "danger",
    verb: str(a, "name") ? i18n.t("chat:approvalAction.forget") : i18n.t("chat:approvalAction.forgetMemory"),
    subject: str(a, "name") ? { text: str(a, "name"), style: "quote" } : undefined,
    meta: [i18n.t("chat:approvalAction.removedForGood")],
  }),
  // The user's own conversations (plan 57). Nothing here deletes, so none is a danger.
  start_conversation: (a) => ({
    ...conversationPresented(START_CONVERSATION_TOOL, a),
    tone: "info",
    meta: [i18n.t("chat:conversationTools.opensUnder")],
    detail: markdown(str(a, "message")),
  }),
  list_conversations: (a) => conversationPresented(LIST_CONVERSATIONS_TOOL, a),
  rename_conversations: (a) => conversationPresented(RENAME_CONVERSATIONS_TOOL, a),
  pin_conversations: (a) => conversationPresented(PIN_CONVERSATIONS_TOOL, a),
  archive_conversations: (a) => conversationPresented(ARCHIVE_CONVERSATIONS_TOOL, a),
  search_past_conversations: (a) => ({
    icon: MessageSquareText,
    tone: "neutral",
    verb: str(a, "query") ? i18n.t("chat:approvalAction.searchPastFor") : i18n.t("chat:approvalAction.searchPast"),
    subject: str(a, "query") ? { text: str(a, "query"), style: "quote" } : undefined,
    meta: [],
  }),
  create_skill: (a) => {
    const files = Array.isArray(a.files)
      ? a.files.map((file) => str(asToolArgs(file) ?? {}, "path")).filter(Boolean)
      : [];
    return {
      icon: Sparkles,
      tone: "neutral",
      verb: str(a, "name") ? i18n.t("chat:approvalAction.createNamedSkill") : i18n.t("chat:approvalAction.createSkill"),
      subject: str(a, "name") ? { text: str(a, "name"), style: "quote" } : undefined,
      meta: [str(a, "description"), files.length ? i18n.t("chat:approvalAction.files", { count: files.length + 1 }) : ""].filter(Boolean),
      detail: markdown(str(a, "instructions")),
    };
  },
  // The Workflow builder asks to change one of the user's saved workflows. The
  // name is the one the call names; the tool opens nothing unless it is the
  // workflow's real name, so what is approved is what opens.
  workflow_open: (a) => ({
    icon: Workflow,
    tone: "info",
    verb: i18n.t("chat:approvalAction.editWorkflow"),
    subject: str(a, "name") ? { text: str(a, "name"), style: "quote" } : undefined,
    meta: [i18n.t("chat:approvalAction.untilPublish")],
  }),
};

// ---------------------------------------------------------------------------
// MCP tools
// ---------------------------------------------------------------------------

/**
 * A remote server's tool reaches the agent as `<prefix>__<tool>`, a catalogue
 * tool under its served name (`tavily-search`), a known one as `server/tool`.
 * Returns the server's display name (when the name carries one) and the bare
 * tool name.
 */
const splitMcpName = (name: string): { server?: string; tool: string } => {
  const sep = name.includes("__") ? "__" : name.includes("/") ? "/" : null;
  if (!sep) return { tool: name };
  const at = name.indexOf(sep);
  return { server: mcpServerTitle(name.slice(0, at)), tool: name.slice(at + sep.length) };
};

/** Tavily's tools, wherever the user's server serves them: the web, read as such. */
const TAVILY: Record<string, (a: ToolArgs, via: string) => Presented> = {
  tavily_search: (a, via) => {
    const results = num(a, "max_results");
    return {
      icon: Globe,
      tone: "info",
      verb: i18n.t("chat:approvalAction.searchWeb"),
      subject: { text: str(a, "query"), style: "quote" },
      meta: [
        via,
        results ? i18n.t("chat:approvalAction.results", { count: results }) : "",
        a.search_depth === "advanced" ? i18n.t("chat:approvalAction.deepSearch") : "",
        str(a, "topic") && str(a, "topic") !== "general" ? str(a, "topic") : "",
        str(a, "time_range") ? i18n.t("chat:approvalAction.pastRange", { range: str(a, "time_range") }) : "",
      ].filter(Boolean),
    };
  },
  tavily_extract: (a, via) => {
    const urls = Array.isArray(a.urls) ? a.urls.filter((u): u is string => typeof u === "string") : [];
    return {
      icon: FileSearch,
      tone: "info",
      verb:
        urls.length === 1
          ? i18n.t("chat:approvalAction.readPage")
          : i18n.t("chat:approvalAction.readPages", { count: urls.length }),
      subject: urls.length === 1 ? { text: hostOf(urls[0]), style: "plain" } : undefined,
      meta: [via, a.extract_depth === "advanced" ? i18n.t("chat:approvalAction.fullText") : ""].filter(Boolean),
      detail: urls.length > 1 ? { kind: "urls", urls } : undefined,
    };
  },
  tavily_crawl: (a, via) => {
    const depth = num(a, "max_depth");
    const limit = num(a, "limit");
    return {
      icon: Globe,
      tone: "info",
      verb: i18n.t("chat:approvalAction.crawl"),
      subject: { text: hostOf(str(a, "url")), style: "plain" },
      meta: [
        via,
        depth ? i18n.t("chat:approvalAction.levelsDeep", { count: depth }) : "",
        limit ? i18n.t("chat:approvalAction.upToPages", { count: limit }) : "",
      ].filter(Boolean),
      detail: markdown(str(a, "instructions")),
    };
  },
  tavily_map: (a, via) => {
    const limit = num(a, "limit");
    return {
      icon: MapIcon,
      tone: "info",
      verb: i18n.t("chat:approvalAction.mapPages"),
      subject: { text: hostOf(str(a, "url")), style: "plain" },
      meta: [via, limit ? i18n.t("chat:approvalAction.upToLinks", { count: limit }) : ""].filter(Boolean),
    };
  },
};

/**
 * An MCP tool: Tavily's read as the web, any other as its own name "via" its
 * server. With the server known from the user's list (`origin`), the tile
 * shows that server and its own hints set the tone (a read-only tool
 * stays neutral, a destructive one is red); without it, the name's prefix is
 * all there is.
 */
const presentMcp = (name: string, args: unknown, origin: McpToolOrigin | null): Presented | null => {
  const split = splitMcpName(name);
  const tool = origin?.tool ?? split.tool;
  const server = origin?.serverName ?? split.server;
  const key = tool.toLowerCase().replace(/-/g, "_");
  const a = asToolArgs(args);
  // The server's own mark fills the tile, whichever sentence the call reads as.
  const mark = origin ? { server: { name: origin.serverName, logo: origin.logo, site: origin.site } } : {};
  const tavily = TAVILY[key];
  if (tavily && a) return { ...tavily(a, i18n.t("chat:approvalAction.via", { server: server ?? "Tavily" })), ...mark };
  if (!server) return null;
  return {
    icon: Plug,
    tone: origin?.destructive ? "danger" : origin?.readOnly ? "neutral" : "warning",
    verb: humaniseName(tool),
    meta: [i18n.t("chat:approvalAction.via", { server })],
    detail: argsDetail(args),
    ...mark,
  };
};

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

/**
 * One gated tool call as the card shows it. `originOf` names the MCP server
 * behind a tool (`useMcpToolOrigins`); without it an MCP tool is known only
 * by a `<prefix>__` in its name.
 */
export const presentApprovalAction = (request: HitlActionRequest, originOf?: McpToolOriginOf): ApprovalAction => {
  const tool = request.toolName?.trim() ?? "";
  const description = request.description?.trim();
  const note = description && !isGenericHitlDescription(description) ? description : undefined;
  const args = asToolArgs(request.args);

  let presented: Presented;
  if (!tool) {
    presented = { icon: Wrench, tone: "neutral", verb: i18n.t("chat:approvalAction.letContinue"), meta: [], detail: argsDetail(request.args) };
  } else if (args && BUILT_IN[tool]) {
    presented = BUILT_IN[tool](args);
  } else {
    presented = presentMcp(tool, request.args, originOf?.(tool) ?? null) ?? {
      icon: Wrench,
      tone: "neutral",
      verb: knownToolTitle(tool, args) ?? humaniseName(tool),
      meta: [],
      detail: argsDetail(request.args),
    };
  }
  // A subject the call left empty says nothing: the verb stands alone.
  if (presented.subject && !presented.subject.text.trim()) presented = { ...presented, subject: undefined };
  return { tool, ...presented, ...(note ? { note } : {}) };
};

/**
 * Every action in an interrupt, as the card shows it. A payload that is not a
 * tool approval (a free-form question an agent raised) becomes one action
 * carrying its text, so nothing is ever shown as a raw dump.
 */
export const presentApprovalActions = (content: unknown, originOf?: McpToolOriginOf): ApprovalAction[] => {
  const requests = hitlActionRequests(content);
  if (requests.length) return requests.map((request) => presentApprovalAction(request, originOf));
  const wrapped = asToolArgs(content);
  const value = wrapped && asToolArgs(wrapped.value) ? asToolArgs(wrapped.value) : wrapped;
  const question =
    typeof content === "string"
      ? content
      : value
        ? [value.question, value.prompt, value.message, value.text, value.description].find(
            (item): item is string => typeof item === "string" && item.trim() !== "",
          )
        : undefined;
  return [
    {
      tool: "",
      icon: Wrench,
      tone: "neutral",
      verb: i18n.t("chat:approvalAction.letContinue"),
      meta: [],
      detail: question?.trim() ? markdown(question) : argsDetail(value),
    },
  ];
};

/** The ask as one line, for the receipt and labels: `Search the web for “MCP”`. */
export const approvalSentence = (action: ApprovalAction): string => {
  if (!action.subject) return action.verb;
  const text = action.subject.style === "quote" ? `“${action.subject.text}”` : action.subject.text;
  return `${action.verb} ${text}`;
};

/**
 * The card's decisions as a resume body's decision fields, the same for the
 * chat's run, a sub-agent task and the builder's Try it: per-call outcomes in
 * `decisions`, plus the overall (legacy) decision — approve unless every call
 * was denied — and the first denial's reason.
 */
export const approvalResumeFields = (decisions: HitlActionDecision[]) => ({
  decision: decisions.some((d) => d.decision === "approve") ? ("approve" as const) : ("reject" as const),
  reason: decisions.find((d) => d.decision === "reject" && d.reason)?.reason,
  decisions,
});

/** Whether an action opens a panel at all: a detail or a note of its own. */
export const hasApprovalPanel = (action: ApprovalAction): boolean => Boolean(action.detail || action.note);

// Past either, a code or prose detail starts cut with a fade: the first lines
// are enough to recognise what is being approved. A command never is.
const LONG_LINES = 10;
const LONG_CHARS = 420;

/** Whether a detail starts cut behind "Show all". */
export const isLongApprovalDetail = (detail: ApprovalDetail): boolean => {
  switch (detail.kind) {
    case "code":
      return lineCount(detail.code) > LONG_LINES;
    case "markdown":
      return detail.text.length > LONG_CHARS || lineCount(detail.text) > LONG_LINES;
    case "fields":
      return detail.fields.reduce((total, field) => total + field.value.length, 0) > LONG_CHARS;
    default:
      return false;
  }
};

/** Markdown the model wrote inside an argument (`**bold**`, `code`, a heading, a link, a list). */
const MARKDOWN_HINT = /\*\*[^*]+\*\*|`[^`]+`|^#{1,6}\s|\[[^\]]+\]\([^)]+\)|^\s*[-*]\s/m;

/** Whether a field's value should be rendered as Markdown rather than shown with its markers. */
export const looksLikeMarkdown = (value: string): boolean => MARKDOWN_HINT.test(value);
