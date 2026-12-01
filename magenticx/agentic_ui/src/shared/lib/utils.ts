import type { CSSProperties } from "react";
import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";
import type {
  AttachmentIn,
  AuthResponse,
  CustomInstructions,
  DateTimeParts,
  PickerSurface,
  SkillTreeNode,
  TimeParts,
  UserProfile,
} from "./types";
import {
  CUSTOM_INSTRUCTIONS_LIMITS,
  DEFAULT_PERSONALITY,
  DEFAULT_REALTIME_VOICE,
  DEFAULT_VOICE_MODE_LANGUAGE,
  NA,
  PERSONALITY_PRESETS,
  REALTIME_VOICES,
  TIME_PICKER_MINUTE_STEP,
  VOICE_MODE_LANGUAGES,
  withCredentials,
  type PersonalityId,
  type RealtimeVoice,
  type VoiceModeLanguage,
} from "./consts";
import { PendingDeletionSchema } from "./schemas";
import { avatarPathFor } from "./api/paths";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Build a nested folder tree from a flat list of "/"-separated skill file
// paths. Folders are inferred from path segments. Sort order: folders before
// files, "SKILL.md" pinned first among files, then alphabetical — the same
// ordering the builder and the read-only viewer both want.
export function buildSkillFileTree(paths: string[], folderPaths: string[] = []): SkillTreeNode[] {
  const root: SkillTreeNode = { name: "", path: "", isDir: true, children: [] };
  const addPath = (raw: string, asDir: boolean) => {
    const parts = raw.split("/").filter(Boolean);
    let cursor = root;
    parts.forEach((segment, index) => {
      const isLast = index === parts.length - 1;
      const fullPath = parts.slice(0, index + 1).join("/");
      const dir = !isLast || asDir;
      let child = cursor.children.find((node) => node.name === segment);
      if (!child) {
        child = { name: segment, path: fullPath, isDir: dir, children: [] };
        cursor.children.push(child);
      } else if (dir) {
        child.isDir = true;
      }
      cursor = child;
    });
  };
  // Seed explicit (possibly empty) folders first, then files — so a folder the
  // user created with no files yet still shows up as a drop target.
  for (const folder of folderPaths) addPath(folder, true);
  for (const raw of paths) addPath(raw, false);
  sortSkillTree(root);
  return root.children;
}

function sortSkillTree(node: SkillTreeNode): void {
  node.children.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    if (a.name === "SKILL.md") return -1;
    if (b.name === "SKILL.md") return 1;
    return a.name.localeCompare(b.name);
  });
  node.children.forEach(sortSkillTree);
}

export function normalizeRealtimeVoice(value: unknown): RealtimeVoice {
  const voice = typeof value === "string" ? value.trim().toLowerCase() : "";
  return REALTIME_VOICES.some((option) => option.id === voice)
    ? (voice as RealtimeVoice)
    : DEFAULT_REALTIME_VOICE;
}

export function normalizeVoiceModeLanguage(value: unknown): VoiceModeLanguage {
  const language = typeof value === "string" ? value.trim().toLowerCase() : "";
  return VOICE_MODE_LANGUAGES.some((option) => option.id === language)
    ? (language as VoiceModeLanguage)
    : DEFAULT_VOICE_MODE_LANGUAGE;
}

// Fail-closed preset validation, same stance as the voice normalizers: an id
// the preset registry doesn't know (e.g. from a stale snapshot) → "default".
export function normalizePersonality(value: unknown): PersonalityId {
  const id = typeof value === "string" ? value.trim().toLowerCase() : "";
  return PERSONALITY_PRESETS.some((preset) => preset.id === id)
    ? (id as PersonalityId)
    : DEFAULT_PERSONALITY;
}

// Coerce any stored/received custom-instructions value into the full app
// shape, re-capping field lengths so oversize data can never round-trip.
export function normalizeCustomInstructions(value: unknown): CustomInstructions {
  const record = (value ?? {}) as Record<string, unknown>;
  const text = (raw: unknown, max: number) => (typeof raw === "string" ? raw.slice(0, max) : "");
  return {
    enabled: record.enabled === true,
    nickname: text(record.nickname, CUSTOM_INSTRUCTIONS_LIMITS.nickname),
    occupation: text(record.occupation, CUSTOM_INSTRUCTIONS_LIMITS.occupation),
    traits: text(record.traits, CUSTOM_INSTRUCTIONS_LIMITS.traits),
    about: text(record.about, CUSTOM_INSTRUCTIONS_LIMITS.about),
  };
}

/** `text` as a literal inside a RegExp: every pattern built from data goes
 *  through this, so a name can neither break the pattern nor make it backtrack. */
export const escapeRegExp = (text: string): string => text.replace(/[-[\]/{}()*+?.\\^$|]/g, "\\$&");

const CSRF_COOKIE_CANDIDATES = ["__Host-mx_csrf", "mx_csrf"];

function getCookieValue(name: string): string | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|; )${escapeRegExp(name)}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : null;
}

export function getCsrfToken(): string | null {
  for (const name of CSRF_COOKIE_CANDIDATES) {
    const value = getCookieValue(name);
    if (value) return value;
  }
  return null;
}

export function withSessionRequest(
  init: RequestInit = {},
  opts: { csrf?: boolean } = {},
): RequestInit {
  const headers = new Headers(init.headers ?? {});
  if (opts.csrf) {
    const csrf = getCsrfToken();
    if (csrf) headers.set("X-CSRF-Token", csrf);
  }
  // Correlation id for end-to-end tracing (UI → bridge → agents → rag). The
  // backend re-validates and regenerates if missing/malformed, so this is
  // best-effort origination, never trusted as-is.
  if (!headers.has("X-Request-ID")) {
    headers.set("X-Request-ID", crypto.randomUUID());
  }
  return withCredentials({
    ...init,
    headers,
  });
}

type AuthResponseUserRecord = {
  createdAt?: string | Date;
  updatedAt?: string | Date;
  lastLoginAt?: string | Date;
  [key: string]: unknown;
};

type AuthResponseRecord = {
  user?: AuthResponseUserRecord;
  [key: string]: unknown;
};

function isAuthResponseRecord(value: unknown): value is AuthResponseRecord {
  return typeof value === "object" && value !== null;
}

/** A user profile off the wire: its timestamps become Dates, a null name absent. */
export function normalizeUserProfile(raw: AuthResponseUserRecord): UserProfile {
  return {
    ...raw,
    preferredName: typeof raw.preferredName === "string" ? raw.preferredName : undefined,
    // The user's own photo wins over a provider URL.
    avatarUrl:
      avatarPathFor(typeof raw.id === "string" ? raw.id : "", raw.avatarUpdatedAt) ??
      (typeof raw.avatarUrl === "string" ? raw.avatarUrl : undefined),
    hasOwnAvatar: typeof raw.avatarUpdatedAt === "string" && raw.avatarUpdatedAt.length > 0,
    createdAt: raw.createdAt ? new Date(raw.createdAt) : new Date(),
    updatedAt: raw.updatedAt ? new Date(raw.updatedAt) : new Date(),
    lastLoginAt: raw.lastLoginAt ? new Date(raw.lastLoginAt) : undefined,
  } as UserProfile;
}

export function normalizeAuthResponse(data: unknown): AuthResponse {
  const normalized = isAuthResponseRecord(data) ? ({ ...data } as AuthResponseRecord) : data;
  if (isAuthResponseRecord(normalized) && normalized.user) {
    normalized.user = normalizeUserProfile(normalized.user);
  }
  if (isAuthResponseRecord(normalized)) {
    // Through its contract: a malformed value reads as "not pending" (null)
    // rather than locking the user onto the pending-deletion screen.
    normalized.pendingDeletion = PendingDeletionSchema.parse(normalized.pendingDeletion);
  }
  return normalized as AuthResponse;
}

const FALLBACK_MIME_BY_EXTENSION: Record<string, string> = {
  txt: "text/plain",
  text: "text/plain",
  md: "text/markdown",
  markdown: "text/markdown",
  json: "application/json",
  csv: "text/csv",
  pdf: "application/pdf",
  doc: "application/msword",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xls: "application/vnd.ms-excel",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
  ppt: "application/vnd.ms-powerpoint",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xml: "application/xml",
  yml: "application/yaml",
  yaml: "application/yaml",
  html: "text/html",
  htm: "text/html",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  ts: "text/plain",
  tsx: "text/plain",
  jsx: "text/plain",
  py: "text/x-python",
  css: "text/css",
  sql: "application/sql",
  sh: "application/x-sh",
};

function resolveUploadMimeType(file: File): string {
  const browserMime = file.type?.trim();
  if (browserMime) return browserMime;

  const extension = file.name.split(".").pop()?.trim().toLowerCase();
  if (extension && FALLBACK_MIME_BY_EXTENSION[extension]) {
    return FALLBACK_MIME_BY_EXTENSION[extension];
  }

  return "application/octet-stream";
}

// Convert File to base64 AttachmentIn format
async function fileToAttachmentIn(file: File): Promise<AttachmentIn> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const base64String = reader.result as string;
      // Remove the data:mime;base64, prefix
      const dataB64 = base64String.split(",")[1];
      resolve({
        name: file.name,
        mime: resolveUploadMimeType(file),
        dataB64,
        size: file.size,
      });
    };
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

// Convert FileAttachment array to AttachmentIn array
/**
 * Base64-encode picked files for the inference start payload.
 *
 * Takes `File[]` rather than `FileAttachment[]`: it only ever read `.file`, so
 * the richer shape forced the single caller to build `{ url, name, type }`
 * wrappers whose fields were then thrown away. `url` in particular was
 * `getImageUrl(file)` — an object URL minted per image per message sent, never
 * rendered and never revoked, pinning the file for the rest of the session.
 */
export async function convertFileAttachments(files: File[]): Promise<AttachmentIn[]> {
  return Promise.all(files.map((file) => fileToAttachmentIn(file)));
}

// Sort helpers
type WithUpdatedAt = { updated_at: string | Date };

export function sortByUpdatedAtDesc<T extends WithUpdatedAt>(items: T[]): T[] {
  // Defensive copy + robust parsing for string or Date
  return [...items].sort((a, b) => {
    const ta =
      typeof a.updated_at === "string" ? new Date(a.updated_at).getTime() : a.updated_at.getTime();
    const tb =
      typeof b.updated_at === "string" ? new Date(b.updated_at).getTime() : b.updated_at.getTime();
    return tb - ta; // newest first
  });
}

// Profile panel display formatters — pure, fall back to the NA sentinel.
export const safeText = (value?: string | null) =>
  value && String(value).trim().length > 0 ? String(value).trim() : NA;

export const fmtDateTime = (value?: Date | string | null) => {
  if (!value) return NA;
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? NA : date.toLocaleString();
};

export const fmtDate = (value?: Date | string | null) => {
  if (!value) return NA;
  const date = typeof value === "string" ? new Date(value) : value;
  return Number.isNaN(date.getTime()) ? NA : date.toLocaleDateString();
};

export const fmtBoolean = (value?: boolean) => {
  if (typeof value !== "boolean") return NA;
  return value ? "Enabled" : "Disabled";
};

// Skill search is intentionally simple: tokenize on whitespace, normalize away
// separators (-, _, ., /) so "gws admin" matches "gws-admin-reports", and
// require every token to appear somewhere in name/description/category.
export const tokenizeSkillQuery = (query: string): string[] =>
  query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((tok) => tok.replace(/[-_./]/g, ""))
    .filter(Boolean);

export const skillMatchesTokens = (
  s: { name: string; description: string; category: string },
  tokens: string[],
): boolean => {
  if (tokens.length === 0) return true;
  const haystack = `${s.name} ${s.description} ${s.category}`.toLowerCase().replace(/[-_./]/g, "");
  return tokens.every((tok) => haystack.includes(tok));
};

// Compact token count for dense UI chips: 1234 → "1.2K", 1_050_000 → "1.05M".
// Millions keep two decimals: at one, a 1,050,000-token window read "1.1M".
export const formatCompactTokens = (value: number): string => {
  const tokens = Math.max(0, Math.round(value));
  return new Intl.NumberFormat(undefined, {
    notation: "compact",
    maximumFractionDigits: tokens >= 1_000_000 ? 2 : 1,
  }).format(tokens);
};

/**
 * How long a model worked: model-call time, not wall-clock (tools and queueing
 * are excluded). Sub-second reads in milliseconds, over a minute in minutes, so
 * the number stays short enough for a tooltip row or a table cell.
 */
export function formatModelTime(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const seconds = ms / 1000;
  if (seconds < 60) return `${seconds.toFixed(1)} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${Math.round(seconds - minutes * 60)}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes - hours * 60}m`;
}

/**
 * A wait in seconds — time to first token, a tool's average run. Always
 * seconds (never "840 ms") so a column of them lines up; two decimals under a
 * second, where the difference between 0.3 s and 0.8 s is the whole story.
 * Past a minute it reads like model time.
 */
export function formatSeconds(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return "—";
  if (ms >= 60_000) return formatModelTime(ms);
  const seconds = ms / 1000;
  return `${seconds.toFixed(seconds < 1 ? 2 : 1)} s`;
}

/** Output speed: whole tokens per second, one decimal when it is slow. */
export function formatTokensPerSecond(value: number): string {
  if (!Number.isFinite(value) || value < 0) return "—";
  return `${value < 10 ? value.toFixed(1) : Math.round(value).toString()} tok/s`;
}

/**
 * Money from micro-USD (the bridge's unit: 1 USD = 1,000,000), as an estimate
 * reads: "$12.34" for a dollar or more, up to four decimals below that so a
 * single answer's "$0.0123" is not rounded to nothing, "< $0.0001" for less,
 * and "—" for no figure at all. Dollars always — the price list is in USD — and
 * the grouping is fixed (en-US) so "$1,234.50" never turns into "$1.234,50".
 */
export function formatCost(micros: number | null | undefined): string {
  if (micros === null || micros === undefined || !Number.isFinite(micros) || micros < 0) return "—";
  const usd = micros / 1_000_000;
  if (usd === 0) return "$0.00";
  if (usd < 0.0001) return "< $0.0001";
  if (usd < 1) {
    // Four decimals, trailing zeros trimmed back to two: $0.50, $0.0123.
    const text = usd.toFixed(4).replace(/0{1,2}$/, "");
    return `$${text}`;
  }
  return `$${usd.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * What a cost figure can honestly say. `costMicros` is null when nothing was
 * recorded (an answer from before pricing); a zero cost with unpriced calls
 * means no model it used has a price — "—", never "$0.00". Some priced, some
 * not: the figure is a floor, so it says "partly unpriced".
 */
export function describeCost(
  costMicros: number | null | undefined,
  unpricedCalls: number | null | undefined = 0,
): { label: string; note: "not priced" | "partly unpriced" | null } {
  const unpriced = unpricedCalls ?? 0;
  if (costMicros === null || costMicros === undefined) return { label: "—", note: null };
  if (costMicros <= 0 && unpriced > 0) return { label: "—", note: "not priced" };
  return { label: formatCost(costMicros), note: unpriced > 0 ? "partly unpriced" : null };
}

// The agents occasionally emit "•" bullets, which Streamdown doesn't treat as
// list markers — normalize them to "-" so every text surface renders the same.
export const normalizeBulletMarkdown = (text: string): string =>
  text
    .split("\n")
    .map((line) => {
      const bulletMatch = line.match(/^(\s*)•\s*/);
      if (!bulletMatch) return line;
      const [, indent] = bulletMatch;
      return `${indent}- ${line.slice(bulletMatch[0].length)}`;
    })
    .join("\n");

/** How long a tool's one-line summary may run (an agent's Tools tab, a Plugins server card). */
const SUMMARY_MAX = 140;

/**
 * A tool's description cut to something a person scans: its first sentence,
 * or the first ~140 characters at a word boundary. The stored text is the
 * model's prompt — an MCP server's can run to hundreds of words — so the row
 * shows the summary and offers the rest on request.
 */
export const summarizeDescription = (text: string): { summary: string; truncated: boolean } => {
  const flat = text.replace(/\s+/g, " ").trim();
  if (!flat) return { summary: "", truncated: false };
  const sentence = flat.match(/^.+?[.!?](?=\s|$)/)?.[0];
  if (sentence && sentence.length <= SUMMARY_MAX) {
    return { summary: sentence, truncated: sentence.length < flat.length };
  }
  if (flat.length <= SUMMARY_MAX) return { summary: flat, truncated: false };
  const cut = flat.slice(0, SUMMARY_MAX);
  const space = cut.lastIndexOf(" ");
  return { summary: `${(space > 80 ? cut.slice(0, space) : cut).replace(/[,;:]$/, "")}…`, truncated: true };
};

// ------------------------------------------------- date & time picker values
// The shared pickers (shared/ui/date-picker, time-picker, date-time-picker)
// read and write the exact strings the native inputs they replace did, so no
// payload changes: "YYYY-MM-DD", "HH:MM" (24-hour) and "YYYY-MM-DDTHH:MM".

/** A number as two digits ("7" → "07"): an hour, a minute, a month or a day. */
export const twoDigits = (n: number): string => String(n).padStart(2, "0");

/** A 24-hour clock time as the time picker's `"HH:MM"` value. */
export const timeValue = (hour: number, minute: number): string => `${twoDigits(hour)}:${twoDigits(minute)}`;

/** A day as the date picker's `"YYYY-MM-DD"` value, read in local time. */
export const toDateValue = (date: Date): string =>
  `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;

/**
 * A `"YYYY-MM-DD"` value as that day's local midnight, or undefined when the
 * string is not one (an impossible day such as Feb 31 included, which `Date`
 * would otherwise roll over into March).
 */
export function parseDateValue(value: string | null | undefined): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value ?? "");
  if (!match) return undefined;
  const [year, month, day] = [Number(match[1]), Number(match[2]) - 1, Number(match[3])];
  const date = new Date(year, month, day);
  return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day ? date : undefined;
}

/** A day the way the date picker shows it: "Mon, Dec 1, 2026". */
export const formatDateLabel = (date: Date): string =>
  date.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });

/** A strict `"HH:MM"` value (00:00–23:59) as its parts, or null when it is not one. */
export function parseTimeValue(value: string | null | undefined): TimeParts | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value ?? "");
  return match ? { hour: Number(match[1]), minute: Number(match[2]) } : null;
}

/**
 * A time the user typed, read leniently ("8:05", "08.05", "0805", "805") and
 * returned as a strict `"HH:MM"`; null when it is not a real 24-hour time.
 */
export function normalizeTypedTime(text: string): string | null {
  const match = /^\s*(\d{1,2})[:.]?(\d{2})\s*$/.exec(text);
  if (!match) return null;
  const [hour, minute] = [Number(match[1]), Number(match[2])];
  return hour < 24 && minute < 60 ? timeValue(hour, minute) : null;
}

/**
 * The time picker's minute column: every `TIME_PICKER_MINUTE_STEP` minutes,
 * plus the current minute when it is off the step (a stored 08:07 still
 * shows as picked instead of silently vanishing from the list).
 */
export function minuteOptions(current: number | null | undefined): number[] {
  const steps = Array.from({ length: 60 / TIME_PICKER_MINUTE_STEP }, (_, at) => at * TIME_PICKER_MINUTE_STEP);
  if (current == null || current < 0 || current > 59 || steps.includes(current)) return steps;
  return [...steps, current].sort((a, b) => a - b);
}

/** A `"YYYY-MM-DDTHH:MM"` value split into its date and time halves ("" for a missing half). */
export function splitDateTimeValue(value: string | null | undefined): DateTimeParts {
  const [date = "", time = ""] = (value ?? "").split("T");
  return {
    date: parseDateValue(date) ? date : "",
    time: parseTimeValue(time.slice(0, 5)) ? time.slice(0, 5) : "",
  };
}

/** A date half and a time half joined back into a `"YYYY-MM-DDTHH:MM"` value. */
export const joinDateTimeValue = (date: string, time: string): string => `${date}T${time}`;

/**
 * Scrolls `viewport` (only it, never the page) so `item` shows: centred, or
 * just inside the nearest edge. `Element.scrollIntoView` would also scroll
 * every ancestor, which moves the page under a popover still being placed.
 * Assumes `item`'s offsetTop is measured from the top of the viewport's
 * content (true for a ScrollArea, whose root is the offset parent).
 */
export function keepInView(viewport: HTMLElement, item: HTMLElement, align: "center" | "nearest"): void {
  const top = item.offsetTop;
  const bottom = top + item.offsetHeight;
  if (align === "center") {
    viewport.scrollTop = Math.max(0, top - (viewport.clientHeight - item.offsetHeight) / 2);
  } else if (top < viewport.scrollTop) {
    viewport.scrollTop = top;
  } else if (bottom > viewport.scrollTop + viewport.clientHeight) {
    viewport.scrollTop = bottom - viewport.clientHeight;
  }
}

const PICKER_SURFACE_VARS: Record<keyof PickerSurface, string> = {
  bg: "--picker-bg",
  fg: "--picker-fg",
  muted: "--picker-muted",
  border: "--picker-border",
  accent: "--picker-accent",
  accentFg: "--picker-accent-fg",
  hover: "--picker-hover",
  hoverStrong: "--picker-hover-strong",
  ring: "--picker-ring",
};

/**
 * A host's picker surface as the inline `--picker-*` variables the picker
 * popovers read (src/styles/pickers.css); undefined for none, so the app
 * tokens apply.
 */
export function pickerSurfaceStyle(surface: Partial<PickerSurface> | undefined): CSSProperties | undefined {
  if (!surface) return undefined;
  const style: Record<string, string> = {};
  for (const [key, value] of Object.entries(surface) as Array<[keyof PickerSurface, string | undefined]>) {
    if (value) style[PICKER_SURFACE_VARS[key]] = value;
  }
  return style as CSSProperties;
}

/** How many decimals a number carries ("0.25" → 2), so stepping 0.1 + 0.2 stays 0.3. */
const decimalsOf = (n: number): number => {
  const text = String(n);
  if (text.includes("e-")) return Number(text.split("e-")[1]);
  return text.includes(".") ? text.split(".")[1].length : 0;
};

/**
 * The number field's stepper: `text` moved one `step` in `direction` (1 for
 * a step `"any"` or none), clamped to `min` / `max`. An empty or unreadable
 * field starts from `min`, else 0, the way the browser's own stepper does.
 */
export function stepNumber(
  text: string,
  direction: 1 | -1,
  { min, max, step }: { min?: number; max?: number; step?: number | "any" },
): number {
  const by = typeof step === "number" && step > 0 ? step : 1;
  const current = text.trim() ? Number(text) : NaN;
  const raw = Number.isFinite(current) ? current + direction * by : (min ?? 0);
  const rounded = Number(raw.toFixed(Math.max(decimalsOf(by), Number.isFinite(current) ? decimalsOf(current) : 0)));
  return Math.min(max ?? Infinity, Math.max(min ?? -Infinity, rounded));
}
