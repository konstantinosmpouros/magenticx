import {
  Activity,
  BookMarked,
  BookOpen,
  Bot,
  Brain,
  CircleStop,
  FileSearch,
  FolderOpen,
  Globe,
  History,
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
  hitlItem,
  isGenericHitlDescription,
  type HitlActionRequest,
  type HitlItem,
} from "@/features/inference/hitl";
import { toolIconFor } from "@/shared/lib/consts";
import { i18n } from "@/shared/lib/i18n";
import { formatBytes, formatDate, formatDateTime } from "@/shared/lib/i18n/format";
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
import { LOOK_BACK_TOOL } from "./lookBack";
import { mcpServerTitle } from "./mcpToolPresentation";
import {
  CREATE_SCHEDULE_TOOL,
  DELETE_SCHEDULE_TOOL,
  LIST_SCHEDULES_TOOL,
  namedSchedules,
  scheduleAsk,
  scheduleFacts,
  scheduleFields,
  UPDATE_SCHEDULE_TOOL,
} from "./scheduleTools";
import { isWorkflowAsk, TEST_STEP_TOOL, workflowAsk } from "./workflowTools";
import {
  asToolArgs,
  basename,
  guidePageName,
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

/**
 * One argument of a call: its name and its value, as plain text. The values of
 * one object, or of one item of a list, carry its name as `group`.
 */
export type ApprovalField = { label: string; value: string; mono?: boolean; group?: string };

/** A field's whole name on one line: "Criteria · From". */
export const fieldName = (field: ApprovalField): string => (field.group ? `${field.group} · ${field.label}` : field.label);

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
  /**
   * Any other call's arguments, label by value. `whole`: never cut behind "Show
   * all", and every value exactly as written, so nothing in it can hide.
   */
  | { kind: "fields"; fields: ApprovalField[]; whole?: boolean };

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

type ArgRow = {
  path: string[];
  value: string;
  mono: boolean;
  /** Says nothing without its name: a number, a yes. */
  named?: boolean;
  /** Written by someone, as opposed to put together here from parts. */
  text?: boolean;
  /** The item of a list it belongs to: "Attendees 2". */
  item?: string;
};

/** One plain value: a text as written, yes or no for a switch. Null when it is empty. */
const plainValue = (value: unknown): Omit<ArgRow, "path"> | null => {
  if (typeof value === "string") return value.trim() ? { value, mono: false, text: true } : null;
  if (typeof value === "boolean") {
    return { value: i18n.t(value ? "chat:approvalSummary.yes" : "chat:approvalSummary.no"), mono: false, named: true };
  }
  return typeof value === "number" ? { value: String(value), mono: true, named: true } : null;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The names a request's own envelope goes by: "Body · Subject" says no more than "Subject". */
const ENVELOPE = /^(body|message)$/i;
/** The names that only say "the value": `{ emailAddress: { address } }` under "To" is just "To". */
const PLAIN_VALUE = /^(address|email|emailAddress|value|text|content|date|dateTime)$/i;
const ENCODED_NAME = /^(content|contentBytes|data|bytes|blob)$|base64/i;
const ENCODED = /^[A-Za-z0-9+/_-]{64,}={0,2}$/;
/** Past this, or over several lines, a value is a text of its own, not one of its item's facts. */
const LONG_ITEM_CHARS = 160;

/**
 * The size of a file sent as base64, or null for anything a person can read.
 * Strict, because what it matches is not shown: one unbroken run or lines of
 * one length, with capitals, small letters and digits. A text of plain words is
 * never taken for one.
 */
const encodedBytes = (name: string | undefined, value: unknown): number | null => {
  if (typeof value !== "string" || !name || !ENCODED_NAME.test(name)) return null;
  const lines = value.trim().split(/\r?\n/);
  if (lines.slice(0, -1).some((line) => line.length < 60 || line.length !== lines[0].length)) return null;
  const packed = lines.join("");
  if (!ENCODED.test(packed) || ![/[A-Z]/, /[a-z]/, /[0-9]/].every((kind) => kind.test(packed))) return null;
  return /^[0-9a-f]+$/i.test(packed) ? null : Math.floor((packed.replace(/=+$/, "").length * 3) / 4);
};

/** A date, or a date with a time, as services write them. */
const MOMENT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_NAME = /date|day|since|until|start|end|due|when|time/i;

/** "Friday, 8 January 2027 at 10:00"; a whole day has no time. The weekday is how people know a meeting. */
const readableMoment = (when: string): string => {
  const wholeDay = DAY.test(when);
  const date = new Date(wholeDay ? `${when}T00:00` : when);
  if (Number.isNaN(date.getTime())) return "";
  return wholeDay ? formatDate(date, { dateStyle: "full" }) : formatDateTime(date, { dateStyle: "full", timeStyle: "short" });
};

/** A choice from a service's list without the name it repeats: colorPreset `LABEL_COLOR_PRESET_DARK_GRAY` is "Dark gray". */
const readableChoice = (name: string, value: string): string | null => {
  if (!/^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/.test(value)) return null;
  const repeated = `_${humaniseName(name).toUpperCase().replace(/ /g, "_")}_`;
  const at = `_${value}`.indexOf(repeated);
  return at < 0 ? null : humaniseName(value.slice(at + repeated.length - 1)) || null;
};

const HTML_TAG = /<(\/?)([a-z][a-z0-9]*)((?:\s+[a-z-]+(?:=(?:"[^"<>]*"|'[^'<>]*'))?)*)\s*\/?>/gi;
const HTML_INLINE = /^(b|strong|i|em|u|s|span|font|small|a)$/;
const HTML_BLOCK = /^(html|body|div|br|hr|p|h[1-6]|ul|ol|li|blockquote|pre|table|thead|tbody|tr|td|th)$/;
const HTML_ENTITIES: Record<string, string> = { nbsp: " ", lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" };

/**
 * A text written as HTML the way its reader sees it, with the address of every
 * link beside it. Null when it holds anything a reader would not see (a comment,
 * a picture, a script, an unknown attribute): that is shown as it was written,
 * so nothing is approved unseen.
 */
const readableHtml = (html: string): string | null => {
  let text = "";
  let end = 0;
  const links: { href: string; from: number }[] = [];
  const source = html.replace(/\s+/g, " ");
  for (const match of source.matchAll(HTML_TAG)) {
    const [tag, close, rawName, attributes] = match;
    const name = rawName.toLowerCase();
    if (!HTML_INLINE.test(name) && !HTML_BLOCK.test(name)) return null;
    if (/url\(/i.test(attributes) || attributes.replace(/\s+(href|style|class|target|rel|dir|lang)=("[^"]*"|'[^']*')/gi, "").trim()) {
      return null;
    }
    text += source.slice(end, match.index);
    end = match.index + tag.length;
    if (name === "a" && !close) {
      links.push({ href: /href=["']([^"']*)["']/i.exec(attributes)?.[1] ?? "", from: text.length });
    } else if (name === "a") {
      const link = links.pop();
      if (link?.href && link.href.replace(/^mailto:/i, "") !== text.slice(link.from).trim()) text += ` (${link.href})`;
    } else if (name === "li") text += close ? "" : "\n• ";
    else if (/^(td|th)$/.test(name)) text += " ";
    else if (HTML_BLOCK.test(name)) text += /^(p|h[1-6])$/.test(name) && close ? "\n\n" : "\n";
  }
  text += source.slice(end);
  if (text.includes("<")) return null;
  return text
    .replace(/&(?:#(\d{1,6})|([a-z]+));/gi, (entity, code: string | undefined, named: string | undefined) =>
      code ? String.fromCodePoint(Math.min(Number(code), 0x10ffff)) : (HTML_ENTITIES[(named ?? "").toLowerCase()] ?? entity),
    )
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
};

/** One item of a list on one line: its texts as they are, anything else with its name ("maria@example.com, Optional: Yes"). */
const itemLine = (rows: ArgRow[]): string =>
  rows
    .map((row) => {
      const name = row.path[row.path.length - 1];
      const value = row.value.replace(/\n+/g, ", ");
      return row.named && name && !PLAIN_VALUE.test(name) ? `${humaniseName(name)}: ${value}` : value;
    })
    .filter(Boolean)
    .join(", ");

const FILE_NAME = /^(path|file_?path|file_?name)$/i;
/** Past this many facts, an item of a list is read as named values, not as one line. */
const ITEM_FACTS = 3;
/** What fits beside its label on one line. */
const ONE_LINE_CHARS = 60;

/**
 * A list as one value, never as a run of commas or JSON. What fits on a line is
 * one line, else each item has its own. Several files are how many they are and
 * how long, so a commit of fifty reads as calmly as one of two; any other item
 * that carries a text of its own is that text under its facts.
 */
const listValue = (items: unknown[]): string => {
  const parsed = items.map((item) => argRows([], item));
  const long = (row: ArgRow) => Boolean(row.text) && (row.value.length > LONG_ITEM_CHARS || row.value.includes("\n"));
  const texts = parsed.flat().filter(long);
  if (!texts.length) {
    const lines = parsed.map(itemLine).filter(Boolean);
    const simple = parsed.every((rows) => rows.length <= 1) && lines.join(", ").length <= ONE_LINE_CHARS;
    return lines.join(simple ? ", " : "\n");
  }
  const names = parsed.map((rows) => rows.find((row) => FILE_NAME.test(row.path[row.path.length - 1] ?? "")));
  if (parsed.length > 1 && names.every(Boolean)) {
    // The name that holds the text in one file holds it in all, also where it is short.
    const at = (row: ArgRow) => row.path.join(".");
    const contents = new Set(texts.map(at));
    const lines = parsed.flat().filter((row) => contents.has(at(row))).reduce((total, row) => total + lineCount(row.value), 0);
    return [
      i18n.t("chat:approvalAction.files", { count: parsed.length }),
      i18n.t("chat:approvalAction.lines", { count: lines }),
    ].join(", ");
  }
  return parsed
    .map((rows) => [itemLine(rows.filter((row) => !long(row))), ...rows.filter(long).map((row) => row.value)].filter(Boolean).join("\n"))
    .join("\n\n");
};

/** The names of a text that is itself what is written (a file, a query): JSON there is the content, not packing. */
const WRITTEN_NAME = /content|text|body|code|script|query|data|message/i;

/** The object or list inside an argument that a model sent as a JSON string, or null. */
const packedJson = (name: string, value: string): object | null => {
  if (WRITTEN_NAME.test(name) || !/^\s*[[{]/.test(value)) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
};

/** `{ dateTime, timeZone }`, one moment written in two parts. */
const zonedMoment = (value: Record<string, unknown>): string | null => {
  const { dateTime, timeZone, ...others } = value;
  if (typeof dateTime !== "string" || !MOMENT.test(dateTime) || Object.keys(others).length) return null;
  const moment = readableMoment(dateTime);
  if (!moment) return null;
  return typeof timeZone === "string" && timeZone ? `${moment} (${timeZone})` : moment;
};

/** `{ contentType, content }`, one text and how it is written. */
const typedText = (value: Record<string, unknown>): string | null => {
  const { contentType, content, ...others } = value;
  if (typeof contentType !== "string" || typeof content !== "string" || !content.trim() || Object.keys(others).length) return null;
  if (/^text$/i.test(contentType)) return content;
  return /^html$/i.test(contentType) ? readableHtml(content) : null;
};

/** A single text as its reader would write it: a moment, a choice, a text kept as HTML. */
const readableText = (name: string, value: string): string =>
  (MOMENT.test(value) || (DAY.test(value) && DAY_NAME.test(name)) ? readableMoment(value) : "") ||
  readableChoice(name, value) ||
  (/html/i.test(name) ? readableHtml(value) : null) ||
  value;

/**
 * An argument as rows, one for each value inside it: an email arrives as one
 * nested object, and its subject, text and recipients are what is decided on.
 * The same rules for every tool of every service; none is known here by name.
 * An empty value inside can mean "clear this", so it is said, and a file
 * sent as base64 is its size.
 */
const argRows = (path: string[], value: unknown): ArgRow[] => {
  const name = path[path.length - 1] ?? "";
  if (isRecord(value) && Object.keys(value).length) {
    const whole = zonedMoment(value) ?? typedText(value);
    if (whole) return [{ path, value: whole, mono: false, text: true }];
    return Object.entries(value)
      .filter(([key]) => key !== "@odata.type")
      .flatMap(([key, item]) => argRows([...path, key], item));
  }
  if (Array.isArray(value) && value.length) {
    const items = value.map((item) => argRows([], item));
    if (path.length && value.every(isRecord) && items.some((rows) => rows.length > ITEM_FACTS)) {
      return items.flatMap((rows, index) => rows.map((row) => ({ ...row, item: `${rowLabel(path)} ${index + 1}` })));
    }
    return [{ path, value: listValue(value), mono: false }];
  }
  const packed = typeof value === "string" ? packedJson(name, value) : null;
  if (packed) return argRows(path, packed);
  const bytes = encodedBytes(name, value);
  if (bytes !== null) {
    return [{ path, value: i18n.t("chat:approvalAction.fileData", { size: formatBytes(bytes) }), mono: false }];
  }
  const field = plainValue(typeof value === "string" ? readableText(name, value) : value);
  if (field) return [{ path, ...field }];
  return path.length > 1 ? [{ path, value: i18n.t("chat:approvalAction.empty"), mono: false, named: true }] : [];
};

/** The way to a value without its envelope: "Body", then "Subject", is just "Subject". */
const wayTo = (path: string[]): string[] => {
  let names = path;
  while (names.length > 1 && ENVELOPE.test(names[0])) names = names.slice(1);
  return names;
};

/** Where a value is, without the names that say nothing: "Subject", "To recipients". */
const rowLabel = (path: string[]): string => {
  let names = wayTo(path);
  while (names.length > 1 && PLAIN_VALUE.test(names[names.length - 1])) names = names.slice(0, -1);
  return names.map(humaniseName).join(" · ");
};

/** Where a value is inside its group, its own name always kept: "Address", "Lat lng · Latitude". */
const innerLabel = (names: string[]): string =>
  names.filter((name, index) => index === names.length - 1 || !PLAIN_VALUE.test(name)).map(humaniseName).join(" · ");

/**
 * Every non-empty argument as a field, in the order the model gave them. An
 * object with several values is a group: its name is said once, for all of them.
 */
const argsDetail = (args: unknown): ApprovalDetail | undefined => {
  const a = asToolArgs(args);
  if (!a) {
    return typeof args === "string" && args.trim() ? { kind: "markdown", text: args.trim() } : undefined;
  }
  const rows = Object.entries(a).flatMap(([key, value]) => argRows([key], value));
  const inside = (row: ArgRow) => (row.item === undefined && wayTo(row.path).length > 1 ? wayTo(row.path)[0] : null);
  const labels = rows.map((row) => rowLabel(row.path));
  const fields = rows.map((row, index): ApprovalField => {
    const { path, value, mono } = row;
    if (row.item !== undefined) return { group: row.item, label: innerLabel(path), value, mono };
    const name = inside(row);
    if (name !== null && rows.filter((other) => inside(other) === name).length > 1) {
      return { group: humaniseName(name), label: innerLabel(wayTo(path).slice(1)), value, mono };
    }
    // Two rows with one short name say the whole way to each.
    const label = labels.indexOf(labels[index]) === labels.lastIndexOf(labels[index]) ? labels[index] : path.map(humaniseName).join(" · ");
    return { label, value, mono };
  });
  return fields.length ? { kind: "fields", fields } : undefined;
};

/** The call's fields with what it is about first, in place of the id that says nothing. */
const withItem = (item: HitlItem, args: unknown): ApprovalDetail | undefined => {
  const label = (key: HitlItem["kind"] | "from" | "to" | "when" | "received") => i18n.t(`chat:approvalAction.item.${key}`);
  const own = Object.entries(asToolArgs(args) ?? {}).filter(([key]) => key !== item.arg);
  // Who the item goes to now is not shown beside whom the call sets: it would read
  // as both. Told by the arguments' names, since the labels are in the user's language.
  const names = own.flatMap(([key, value]) => argRows([key], value)).flatMap((row) => row.path);
  const sets = (name: RegExp) => names.some((part) => name.test(part));
  const facts = [
    { label: label(item.kind), value: item.title },
    { label: label("from"), value: sets(/^from$/i) ? "" : item.from },
    { label: label("to"), value: sets(/^to(_?recipients)?$/i) ? "" : item.to },
    { label: label(item.kind === "event" ? "when" : "received"), value: item.when ? readableMoment(item.when) : "" },
  ].filter((fact) => fact.value);
  if (!facts.length) return undefined;
  const rest = argsDetail(Object.fromEntries(own));
  return { kind: "fields", fields: [...facts, ...(rest?.kind === "fields" ? rest.fields : [])] };
};

const markdown = (text: string): ApprovalDetail | undefined =>
  text.trim() ? { kind: "markdown", text: undoDoubleEscaping(text.trim()) } : undefined;

// ---------------------------------------------------------------------------
// Built-in tools
// ---------------------------------------------------------------------------

/** A title as plain text on one line, inside Markdown. */
const plain = (title: string) => title.replace(/\s+/g, " ").replace(/([\\`*_[\]<>#|~$])/g, "\\$1");

/**
 * A call about the user's conversations: one is named in the ask itself, several
 * are listed under it. A rename shows each old title beside its new one.
 */
const conversationPresented = (tool: string, args: ToolArgs): Presented => {
  const { verb, subject } = conversationAsk(tool, args);
  const named = namedConversations(args);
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

/**
 * A call about the user's schedules, the time under the ask in plain words. It
 * will act when nobody is looking, so what it is told to do is read whole.
 */
const schedulePresented = (tool: string, args: ToolArgs): Presented => {
  const { verb, subject } = scheduleAsk(tool, args);
  const fields = tool === LIST_SCHEDULES_TOOL ? [] : scheduleFields(tool, args);
  return {
    icon: toolIconFor(tool, args) ?? Wrench,
    tone: tool === LIST_SCHEDULES_TOOL ? "neutral" : "info",
    verb,
    subject: subject ? { text: subject, style: "quote" } : undefined,
    meta: scheduleFacts(args),
    detail: fields.length ? { kind: "fields", fields, whole: true } : undefined,
  };
};

/**
 * A workflow to make live, or a step of it to test for real: read whole, in
 * plain words. What a tested step sends is shown as any other call's arguments.
 */
const workflowPresented = (tool: string, args: ToolArgs | null, description: string | undefined): Presented => {
  const ask = workflowAsk(tool, args, description);
  const sent = ask.args ? argsDetail(ask.args) : undefined;
  const fields = [...ask.rows, ...(sent?.kind === "fields" ? sent.fields : [])];
  return {
    icon: toolIconFor(tool, args) ?? Workflow,
    tone: tool === TEST_STEP_TOOL ? "warning" : "info",
    verb: ask.verb,
    subject: { text: ask.subject, style: "quote" },
    meta: ask.facts,
    detail: fields.length ? { kind: "fields", fields, whole: true } : undefined,
  };
};

const subagentCheck = (a: ToolArgs): Presented => ({
  icon: ScanSearch,
  tone: "neutral",
  verb: i18n.t("chat:approvalAction.checkSession"),
  meta: [shortId(str(a, "task_id"))].filter(Boolean),
});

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
  check_subagent: subagentCheck,
  // Its earlier name, in saved conversations.
  check_session: subagentCheck,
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
  list_schedules: (a) => schedulePresented(LIST_SCHEDULES_TOOL, a),
  create_schedule: (a) => schedulePresented(CREATE_SCHEDULE_TOOL, a),
  // Pausing one, or letting it run again, is the ask itself: nothing more to read.
  update_schedule: (a) => schedulePresented(UPDATE_SCHEDULE_TOOL, a),
  delete_schedule: (a) => {
    const named = namedSchedules(a);
    return {
      ...schedulePresented(DELETE_SCHEDULE_TOOL, a),
      tone: "danger",
      meta: [i18n.t("chat:scheduleTools.chatsStay", { count: named.length })],
      detail: named.length > 1 ? { kind: "markdown", text: named.map((item) => `- ${plain(item.title)}`).join("\n") } : undefined,
    };
  },
  user_guide: (a) => ({
    icon: BookMarked,
    tone: "neutral",
    verb: knownToolTitle("user_guide", null) ?? humaniseName("user_guide"),
    subject: str(a, "page") ? { text: guidePageName(str(a, "page")), style: "plain" } : undefined,
    meta: [],
  }),
  user_setup: (a) => ({
    icon: toolIconFor("user_setup", a) ?? Wrench,
    tone: "neutral",
    verb: knownToolTitle("user_setup", a) ?? humaniseName("user_setup"),
    meta: [],
  }),
  search_past_conversations: (a) => ({
    icon: MessageSquareText,
    tone: "neutral",
    verb: str(a, "query") ? i18n.t("chat:approvalAction.searchPastFor") : i18n.t("chat:approvalAction.searchPast"),
    subject: str(a, "query") ? { text: str(a, "query"), style: "quote" } : undefined,
    meta: [],
  }),
  [LOOK_BACK_TOOL]: (a) => ({
    icon: History,
    tone: "neutral",
    verb: str(a, "words") ? i18n.t("chat:approvalAction.lookBackFor") : i18n.t("chat:approvalAction.lookBack"),
    subject: str(a, "words") ? { text: str(a, "words"), style: "quote" } : undefined,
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
  } else if (isWorkflowAsk(tool)) {
    presented = workflowPresented(tool, args, description);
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
  const item = hitlItem(description);
  const named = item ? withItem(item, request.args) : undefined;
  if (named) presented = { ...presented, detail: named };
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
const LONG_FIELD_LINES = 14;

/** Whether a detail starts cut behind "Show all". */
export const isLongApprovalDetail = (detail: ApprovalDetail): boolean => {
  switch (detail.kind) {
    case "code":
      return lineCount(detail.code) > LONG_LINES;
    case "markdown":
      return detail.text.length > LONG_CHARS || lineCount(detail.text) > LONG_LINES;
    case "fields":
      return (
        !detail.whole &&
        (detail.fields.reduce((total, field) => total + field.value.length, 0) > LONG_CHARS ||
          detail.fields.reduce((total, field) => total + lineCount(field.value), 0) > LONG_FIELD_LINES)
      );
    default:
      return false;
  }
};

/** Markdown the model wrote inside an argument (`**bold**`, `code`, a heading, a link, a list). */
const MARKDOWN_HINT = /\*\*[^*]+\*\*|`[^`]+`|^#{1,6}\s|\[[^\]]+\]\([^)]+\)|^\s*[-*]\s/m;

/** Whether a field's value should be rendered as Markdown rather than shown with its markers. */
export const looksLikeMarkdown = (value: string): boolean => MARKDOWN_HINT.test(value);
