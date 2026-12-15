/**
 * Reading a tool's JSON result when the UI has no view made for that tool (any
 * MCP server's tool, mostly): parse it, even when the bridge cut it mid-way,
 * and find the list of records most results are (repositories, issues, pages,
 * customers) so each can be shown as one row instead of every field it has.
 *
 * The bridge stores at most `INFERENCE_TOOL_RESULT_MAX_CHARS` (16,000) of a
 * result, so a long answer arrives cut inside an item and `JSON.parse` refuses
 * it. `parseJsonResult` drops the unfinished part and closes what was open, so
 * the items that did arrive still show; the step says the result was cut.
 *
 * Everything read here is untrusted text from a third-party server. Nothing
 * becomes HTML; links pass `safeHttpUrl` where they are drawn.
 *
 * Pure functions only; rendering is `message_parts/JsonResultView.tsx`.
 */

import { formatDate, formatNumber } from "@/shared/lib/i18n/format";
import { i18n } from "@/shared/lib/i18n";
import { plainSnippet } from "@/shared/lib/citations";

export type JsonRecord = Record<string, unknown>;

export type ParsedJsonResult = {
  value: unknown;
  /** The text was cut: the unfinished tail was dropped to read the rest. */
  repaired: boolean;
};

/** How many cut points `repairCutJson` tries, newest first, before giving up. */
const MAX_REPAIR_TRIES = 24;

const isRecord = (value: unknown): value is JsonRecord =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/**
 * JSON cut mid-way, made whole again: cut back to the end of the last complete
 * member or element, then close every array and object still open there. Null
 * when no cut point gives valid JSON (the text was not JSON at all).
 */
const repairCutJson = (text: string): unknown => {
  // Each candidate: where to cut, and the closers still owed at that point.
  const cuts: { at: number; closers: string }[] = [];
  const stack: string[] = [];
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === "{") stack.push("}");
    else if (ch === "[") stack.push("]");
    else if (ch === "}" || ch === "]") {
      stack.pop();
      // Just after a closed container: everything before is complete.
      if (stack.length) cuts.push({ at: i + 1, closers: [...stack].reverse().join("") });
    } else if (ch === "," && stack.length) {
      // Before a comma: the member or element it ends is complete.
      cuts.push({ at: i, closers: [...stack].reverse().join("") });
    }
  }

  for (let n = cuts.length - 1, tries = 0; n >= 0 && tries < MAX_REPAIR_TRIES; n -= 1, tries += 1) {
    const { at, closers } = cuts[n];
    try {
      return JSON.parse(text.slice(0, at) + closers);
    } catch {
      // A cut inside an object between a key and its value; try an earlier one.
    }
  }
  return null;
};

/**
 * A result's JSON — an object or an array, never a bare string or number —
 * repaired when the text was cut. Null for anything that is not JSON.
 */
export const parseJsonResult = (text: unknown): ParsedJsonResult | null => {
  if (typeof text !== "string") return null;
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return null;
  try {
    const value: unknown = JSON.parse(trimmed);
    return value && typeof value === "object" ? { value, repaired: false } : null;
  } catch {
    const value = repairCutJson(trimmed);
    return value && typeof value === "object" ? { value, repaired: true } : null;
  }
};

// ---------------------------------------------------------------------------
// The list of records in a result
// ---------------------------------------------------------------------------

export type RecordList = {
  items: JsonRecord[];
  /** How many there are in all, when the result says (`total_count`). */
  total: number | null;
  /** The rest of the object the list came in (a page's title, status…), or null. */
  details: JsonRecord | null;
};

const TOTAL_KEYS = ["total_count", "totalCount", "total", "count", "total_results"];

/** Mostly objects: a list of records, not a list of values. */
const isRecordArray = (value: unknown): value is unknown[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  value.filter(isRecord).length >= Math.ceil(value.length * 0.8);

/**
 * A cut result's last record is often only its first few fields (the repair
 * closes it wherever the text stopped). Records of one API share their fields,
 * so a last one with fewer than the one before it is that half, and dropped.
 */
const withoutHalfRecord = (items: JsonRecord[], cut: boolean): JsonRecord[] => {
  if (!cut || items.length < 2) return items;
  const fields = (record: JsonRecord) => Object.keys(record).length;
  return fields(items[items.length - 1]) < fields(items[items.length - 2]) ? items.slice(0, -1) : items;
};

/**
 * The records a result is about: the result itself when it is a list of
 * objects, or the longest such list on its top level (`items`, `results`,
 * `issues`…). Null when it has none — the result is one thing, not a list.
 * `cut`: the result was cut, so a half last record is dropped.
 */
export const findRecordList = (value: unknown, cut = false): RecordList | null => {
  if (isRecordArray(value)) return { items: withoutHalfRecord(value.filter(isRecord), cut), total: null, details: null };
  if (!isRecord(value)) return null;
  let best: unknown[] | null = null;
  let bestKey = "";
  for (const [key, item] of Object.entries(value)) {
    if (isRecordArray(item) && (!best || item.length > best.length)) {
      best = item;
      bestKey = key;
    }
  }
  if (!best) return null;
  const totalKey = TOTAL_KEYS.find((key) => typeof value[key] === "number" && Number.isFinite(value[key]));
  // What else the object says (a page's title, its status): shown above the rows.
  const details = Object.fromEntries(
    Object.entries(value).filter(([key, item]) => key !== bestKey && key !== totalKey && item !== null && item !== "" && item !== false),
  );
  return {
    items: withoutHalfRecord(best.filter(isRecord), cut),
    total: totalKey ? (value[totalKey] as number) : null,
    details: Object.keys(details).length ? details : null,
  };
};

// ---------------------------------------------------------------------------
// One record as a row
// ---------------------------------------------------------------------------

export type RecordRow = {
  title: string;
  /** Where the record lives on the web (not yet checked as http(s)). */
  href: string | null;
  /** Its description or summary, as plain text. */
  text: string | null;
  /** Up to four short facts: language, ★ stars, state, the last change. */
  facts: string[];
};

/** Field names in the order they make a good title. */
const TITLE_KEYS = [
  "full_name", "title", "name", "display_name", "displayName", "login", "subject",
  "key", "identifier", "filename", "path", "email", "id",
];
/** A page for people beats an API URL (`html_url` before `url`). */
const LINK_KEYS = ["html_url", "web_url", "webUrl", "permalink", "url", "link", "href"];
const TEXT_KEYS = ["description", "summary", "snippet", "body", "content", "text", "message"];
const PERSON_KEYS = ["assignee", "author", "user", "creator", "owner"];
const UPDATED_KEYS = ["updated_at", "updatedAt", "last_edited_time", "modified", "pushed_at"];
const CREATED_KEYS = ["created_at", "createdAt", "created_time", "date"];

const MAX_FACTS = 4;

/** Keys that are plumbing, never a fact worth a glance: ids, hashes, API links. */
const PLUMBING_KEY = /(^|_)(id|uuid|sha|hash|node_id|etag|cursor)$|_url$|^url$|^href$|^link$/i;
/** Every key the named facts above already read. */
const NAMED_KEYS = new Set([
  ...TITLE_KEYS, ...LINK_KEYS, ...TEXT_KEYS, ...PERSON_KEYS, ...UPDATED_KEYS, ...CREATED_KEYS,
  "number", "state", "status", "language", "stargazers_count", "stars", "star_count", "priority",
]);
const MAX_TEXT = 280;

const short = (value: unknown, max = 40): string | null => {
  if (typeof value === "number" && Number.isFinite(value)) return formatNumber(value);
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim();
  return text && text.length <= max ? text : null;
};

const firstString = (record: JsonRecord, keys: string[]): string | null => {
  for (const key of keys) {
    const value = record[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return null;
};

/** A person or an account, named: a string, or an object's login / name. */
const personName = (value: unknown): string | null => {
  if (typeof value === "string") return short(value);
  if (isRecord(value)) return short(value.login ?? value.name ?? value.display_name ?? value.email);
  return null;
};

/** `2026-12-03T06:04:21Z` → `3 Dec 2026`; null when it is not a date. */
export const formatResultDate = (value: unknown): string | null => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return formatDate(date, { day: "numeric", month: "short", year: "numeric" });
};

/**
 * One record as a row: its name, its link, a line about it and a few facts,
 * read from the field names most APIs share (GitHub, Linear, Notion, Jira,
 * Stripe…). A record with none of them is titled by its first short value.
 */
export const recordRow = (record: JsonRecord, index: number): RecordRow => {
  const title =
    firstString(record, TITLE_KEYS) ??
    Object.values(record).map((value) => short(value, 80)).find(Boolean) ??
    i18n.t("chat:jsonResult.item", { number: index + 1 });

  const href = LINK_KEYS.map((key) => record[key]).find(
    (value): value is string => typeof value === "string" && /^https?:\/\//i.test(value),
  ) ?? null;

  const rawText = TEXT_KEYS.map((key) => record[key]).find(
    (value): value is string => typeof value === "string" && value.trim() !== "" && value.trim() !== title,
  );
  const cleaned = rawText ? plainSnippet(rawText) : "";
  const text = cleaned ? (cleaned.length > MAX_TEXT ? `${cleaned.slice(0, MAX_TEXT - 1)}…` : cleaned) : null;

  const facts: string[] = [];
  const add = (fact: string | null) => {
    if (fact && facts.length < MAX_FACTS && !facts.includes(fact)) facts.push(fact);
  };
  if (typeof record.number === "number" && !title.includes(`#${record.number}`)) add(`#${record.number}`);
  add(short(record.state ?? record.status, 24));
  add(short(record.language, 24));
  const stars = record.stargazers_count ?? record.stars ?? record.star_count;
  if (typeof stars === "number") add(`★ ${formatNumber(stars)}`);
  const priority = short(record.priority, 24);
  add(priority ? i18n.t("chat:jsonResult.priority", { value: priority }) : null);
  for (const key of PERSON_KEYS) {
    const person = personName(record[key]);
    // An owner already in the title (`octocat/hello`) says nothing new.
    if (person && !title.toLowerCase().includes(person.toLowerCase())) {
      add(person);
      break;
    }
  }
  const updated = UPDATED_KEYS.map((key) => formatResultDate(record[key])).find(Boolean);
  const created = CREATED_KEYS.map((key) => formatResultDate(record[key])).find(Boolean);
  add(
    updated
      ? i18n.t("chat:jsonResult.updated", { date: updated })
      : created
        ? i18n.t("chat:jsonResult.created", { date: created })
        : null,
  );
  // A record the named fields say little about (a plan, a product, a row of a
  // table): its other short values, in the order the server gave them.
  if (facts.length < 2) {
    for (const [key, value] of Object.entries(record)) {
      if (NAMED_KEYS.has(key) || PLUMBING_KEY.test(key)) continue;
      const fact = short(value, 32);
      if (fact && fact !== title) add(fact);
    }
  }

  return { title, href, text, facts };
};
