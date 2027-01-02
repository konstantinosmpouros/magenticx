/**
 * Runtime response contracts for the backend API — the single source of truth
 * for the *shape* of what the network returns.
 *
 * Why this file exists: `fetch(...).then(r => r.json() as T)` is a compile-time
 * fiction. TypeScript believes the cast; the runtime guarantees nothing. If the
 * bridge renames a field, returns `null` where a string was expected, or drops a
 * key, the bad value propagates deep into the UI and surfaces as a crash far from
 * its cause. These Zod schemas validate at the one boundary we do not control —
 * the network — and, for the simpler shapes, are the source the TypeScript types
 * are *inferred* from (`z.infer`), so the contract is declared exactly once.
 *
 * This module is deliberately near the bottom: it imports only `zod` and a few
 * leaf helpers, never `types/`, so `types/` can safely `z.infer` from these
 * schemas without a circular import (`types → schemas`, never the reverse).
 *
 * Two tiers of schema live here:
 *   1. Fully-inferred contracts (Skill, Tool, Memory, …) — the schema `.transform`s
 *      the raw wire object into the exact app shape, and the app type is
 *      `z.infer<typeof …Schema>`. The `.transform` style (rather than `z.object`
 *      with per-field `.catch`) is used on purpose: it yields REQUIRED output keys,
 *      whereas a `.catch`-ed object field is inferred as an OPTIONAL key.
 *   2. Loose gates (`WireObjectSchema`, `WireObjectArraySchema`) — used for the
 *      complex domain objects (messages, conversations, runs, tasks) whose
 *      snake→camel mapping still lives in the proven `consts/transforms/` modules. The
 *      gate only asserts "this is an object / array of objects" so a malformed
 *      body is caught before it reaches the transform.
 *
 * Defaulting policy: each mapper applies the same per-field fallback the old
 * hand-mappers used (`?? ""`, `?? null`, `Boolean(...)`), so a field-level
 * mismatch degrades gracefully instead of rejecting the whole response.
 */
import { z } from "zod";

import { avatarPathFor } from "./api/paths";
import { isCanvasDocumentPath } from "./canvasDocuments";
import { LIVE_PAGE_ADDRESS, LIVE_PAGE_ERROR_LIMITS, PAGE_ASK_LIMITS, PAGE_ELEMENT_KINDS } from "./livePages";
import { ERROR_BRANCH, readSettingsSupport, readStepSettings } from "./workflowStepSettings";

// ---------------------------------------------------------------------------
// Loose gates — assert the container shape only. The camel-mapping for these
// domain objects stays in consts/transforms/ (transformMessage, transformConversation…).
// ---------------------------------------------------------------------------
export const WireObjectSchema = z.record(z.string(), z.unknown());

/** Where a conversation was left; null when it gets no recap. */
export const RecapSchema = z.object({ recap: z.string().nullable() });
export const WireObjectArraySchema = z.array(z.record(z.string(), z.unknown())).catch([]);
/** One time a schedule ran, by itself or by hand. */
export const ScheduledTaskRunSchema = z.object({
  id: z.string(),
  taskId: z.string(),
  /** Null when no answer could start. */
  conversationId: z.string().nullable(),
  messageId: z.string().nullable(),
  byHand: z.boolean(),
  startedAt: z.string().transform((value) => new Date(value)),
  /** A skipped one never started. */
  status: z.enum(["running", "waiting", "completed", "failed", "cancelled", "skipped"]),
  error: z.string().nullable(),
});
/** A page of a schedule's runs, and how many it has in all. */
export const ScheduledTaskRunPageSchema = z.object({ items: z.array(ScheduledTaskRunSchema), total: z.number() });

// A compaction request's reply (plan 34): the status, and the answer it was
// recorded on — a raw message object, mapped by transformMessage.
export const CompactConversationResponseSchema = z.object({
  status: z.enum(["compacted", "nothing_to_compact"]),
  message: z.record(z.string(), z.unknown()).nullable().catch(null),
});

// A fastapi-pagination `Page` envelope — `{ items, total, page, size, pages }` —
// unwrapped to just the rows. A bare array is accepted too: not every list
// endpoint is paginated, and these callers have always tolerated both shapes.
//
// Use this, NOT WireObjectArraySchema, for any paginated endpoint. That schema
// is `z.array(...).catch([])`, so a Page object fails its array check, hits the
// `.catch`, and yields an EMPTY LIST. Because `.catch` makes `safeParse`
// *succeed*, the dev-strict branch in http.ts never fires — the list would come
// back silently empty in every environment.
export const WirePageItemsSchema = z
  .union([
    z.array(z.record(z.string(), z.unknown())),
    z.object({ items: z.array(z.record(z.string(), z.unknown())).catch([]) }).transform((page) => page.items),
  ])
  .catch([]);

// ---------------------------------------------------------------------------
// Agent plan snapshot (the PLAN_SNAPSHOT AG-UI custom event payload).
//
// Lives here rather than beside the other AG-UI schemas because `RunTimeline`
// in shared/lib/types names `PlanSnapshot`, and shared/ must not import from
// features/. Keeping the schema (not a hand-copied type) in this zod-only leaf
// means the shared type stays derived from the wire contract and cannot drift.
// features/inference/agui.ts re-exports these for its own consumers.
// ---------------------------------------------------------------------------
const PlanMetadataSchema = z.record(z.string(), z.any());

const PlanItemStatusSchema = z.enum(["pending", "in_progress", "completed"]);
export type PlanItemStatus = z.infer<typeof PlanItemStatusSchema>;

const PlanItemSchema = z.object({
  content: z.string(),
  status: PlanItemStatusSchema,
  metadata: PlanMetadataSchema.nullish(),
});

export const PlanSnapshotSchema = z.object({
  items: z.array(PlanItemSchema),
  updated_at: z.number().nullish(),
  metadata: PlanMetadataSchema.nullish(),
});
export type PlanSnapshot = z.infer<typeof PlanSnapshotSchema>;

// A plain string list (e.g. the per-(user, agent) enabled-skill names). Non-string
// entries are coerced with String(); a non-array body degrades to [].
export const StringListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((entries) => entries.map(String));

// ---------------------------------------------------------------------------
// Skills: the remote catalogue search + the user's pool
// ---------------------------------------------------------------------------
// An upstream link is rendered as an <a href>, so only an https URL survives —
// a `javascript:` or `data:` value from a compromised response must never
// reach the DOM as a link.
const safeHttpsUrl = (value: unknown): string | null =>
  typeof value === "string" && /^https:\/\/[^\s]+$/.test(value) ? value : null;
const optionalString = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

// Where a remote pool skill came from. `commit` is the upstream commit, or the
// artifact's `sha256:` digest for a publisher-hosted skill; `licence` is null
// for those (the publisher distributes them itself).
const toRemoteProvenance = (
  raw: unknown,
): {
  sourceId: string;
  sourceLabel: string;
  commit: string | null;
  licence: string | null;
  upstreamUrl: string | null;
} | null => {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.source_id !== "string" || !r.source_id) return null;
  return {
    sourceId: r.source_id,
    sourceLabel: typeof r.source_label === "string" ? r.source_label : r.source_id,
    commit: optionalString(r.commit),
    licence: optionalString(r.licence),
    upstreamUrl: safeHttpsUrl(r.upstream_url),
  };
};

// `type` keeps the three server kinds; anything unknown reads as "global" (the
// legacy catalogue reference) rather than being promoted to something it is
// not. `source_path` is opaque on the frontend and kept snake_case.
const toUserSkill = (raw: Record<string, unknown>) => ({
  name: typeof raw.name === "string" ? raw.name : "unknown-skill",
  type: (raw.type === "custom" || raw.type === "remote" ? raw.type : "global") as
    | "global"
    | "custom"
    | "remote",
  description: typeof raw.description === "string" ? raw.description : "",
  source_path: typeof raw.source_path === "string" ? raw.source_path : "",
  category: typeof raw.category === "string" ? raw.category : "",
  provenance: toRemoteProvenance(raw.provenance),
});
export const UserSkillSchema = z.record(z.string(), z.unknown()).transform(toUserSkill);
export const UserSkillListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((rows) => rows.map((row) => toUserSkill(row as Record<string, unknown>)));
export type UserSkill = z.infer<typeof UserSkillSchema>;

// One file inside a skill folder. `path` is relative to the skill root and
// "/"-separated; `content` is UTF-8 text or base64 for binary assets. `size` is
// the decoded byte length — present on reads, omitted on create, so it stays an
// optional key (hence the explicit return annotation).
const toSkillFile = (
  raw: Record<string, unknown>,
): { path: string; content: string; encoding: "utf-8" | "base64"; size?: number } => ({
  path: typeof raw.path === "string" ? raw.path : "",
  content: typeof raw.content === "string" ? raw.content : "",
  encoding: raw.encoding === "base64" ? "base64" : "utf-8",
  size: typeof raw.size === "number" ? raw.size : undefined,
});
const SkillFileSchema = z.record(z.string(), z.unknown()).transform(toSkillFile);
export type SkillFile = z.infer<typeof SkillFileSchema>;

// User-pool entry joined with its file inventory. `content` is the SKILL.md body
// (quick preview); `files` is the full on-disk tree with path-less entries dropped.
export const UserSkillDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  ...toUserSkill(raw),
  content: typeof raw.content === "string" ? raw.content : "",
  files: Array.isArray(raw.files)
    ? raw.files.map((f) => toSkillFile(f as Record<string, unknown>)).filter((f) => f.path)
    : [],
}));
export type UserSkillDetail = z.infer<typeof UserSkillDetailSchema>;

// One result of the remote catalogue search. Added by (sourceId, skillId).
const toCatalogueSkill = (raw: Record<string, unknown>) => ({
  sourceId: typeof raw.source_id === "string" ? raw.source_id : "",
  sourceLabel: typeof raw.source_label === "string" ? raw.source_label : "",
  skillId: typeof raw.skill_id === "string" ? raw.skill_id : "",
  name: typeof raw.name === "string" ? raw.name : "",
  description: typeof raw.description === "string" ? raw.description : "",
  category: typeof raw.category === "string" ? raw.category : "",
  /** Its Skills-tab section, decided by the server ("" from an older one). */
  section: typeof raw.section === "string" ? raw.section : "",
  licence: optionalString(raw.licence),
  commit: optionalString(raw.commit),
  upstreamUrl: safeHttpsUrl(raw.upstream_url),
});
export type CatalogueSkill = ReturnType<typeof toCatalogueSkill>;

// A catalogue result opened before it is added: the search row plus its whole
// SKILL.md and its file tree, for the read-only viewer. `files` is parsed like
// a user skill's (path-less entries dropped); a binary or oversized file
// arrives with no content and the base64 encoding, shown as a size placeholder.
export const CatalogueSkillDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  ...toCatalogueSkill(raw),
  content: typeof raw.content === "string" ? raw.content : "",
  files: Array.isArray(raw.files)
    ? raw.files.map((f) => toSkillFile((f ?? {}) as Record<string, unknown>)).filter((f) => f.path)
    : [],
}));
export type CatalogueSkillDetail = z.infer<typeof CatalogueSkillDetailSchema>;

// A page of search results. `total` counts every match, not just this page;
// `remoteEnabled` is false when the server has remote sources switched off.
// Rows without an id are dropped: they could not be added anyway.
export const CatalogueSearchPageSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  results: Array.isArray(raw.results)
    ? raw.results
        .map((row) => toCatalogueSkill((row ?? {}) as Record<string, unknown>))
        .filter((row) => row.sourceId && row.skillId)
    : [],
  total: typeof raw.total === "number" ? raw.total : 0,
  limit: typeof raw.limit === "number" ? raw.limit : 0,
  offset: typeof raw.offset === "number" ? raw.offset : 0,
  remoteEnabled: raw.remote_enabled === true,
}));
export type CatalogueSearchPage = z.infer<typeof CatalogueSearchPageSchema>;

// A platform skill (plan 44): shipped with the agents image and always on for
// every deep agent — nothing to add, assign or remove. `licence` is what the
// skill's own LICENSE.txt carries (null when unrecognised); `sourceCommit` is
// the upstream commit it was taken from. Rows without a name are dropped.
const toPlatformSkill = (raw: Record<string, unknown>) => ({
  name: typeof raw.name === "string" ? raw.name : "",
  description: typeof raw.description === "string" ? raw.description : "",
  licence: optionalString(raw.licence),
  sourceLabel: typeof raw.source_label === "string" ? raw.source_label : "",
  sourceCommit: optionalString(raw.source_commit),
  upstreamUrl: safeHttpsUrl(raw.upstream_url),
  fileCount: typeof raw.file_count === "number" ? raw.file_count : 0,
});
export type PlatformSkill = ReturnType<typeof toPlatformSkill>;
export const PlatformSkillListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((rows) =>
    rows
      .map((row) => toPlatformSkill((row ?? {}) as Record<string, unknown>))
      .filter((row) => row.name),
  );

// One platform skill with its full SKILL.md text and its file tree, for the
// read-only viewer. `files` is parsed like a user skill's: path-less entries
// dropped. A binary or oversized file arrives with no content and the base64
// encoding, which the viewer shows as a size placeholder.
export const PlatformSkillDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  ...toPlatformSkill(raw),
  content: typeof raw.content === "string" ? raw.content : "",
  files: Array.isArray(raw.files)
    ? raw.files.map((f) => toSkillFile((f ?? {}) as Record<string, unknown>)).filter((f) => f.path)
    : [],
}));
export type PlatformSkillDetail = z.infer<typeof PlatformSkillDetailSchema>;

// ---------------------------------------------------------------------------
// User-authored agents (the agent builder) — /v1/agents/{user}/custom
// ---------------------------------------------------------------------------
// Where an agent in the catalog comes from: the platform's own, or one the user
// built. Sent on every row of `/catalog/agents` and `/custom`; the Agents pages
// and the chat picker split on it instead of cross-checking the `/custom` list.
export const AgentKindSchema = z.enum(["platform", "custom"]);
export type AgentKind = z.infer<typeof AgentKindSchema>;

// What `/custom?include=summary` adds to each row, for the gallery's cards. Every
// field is nullable and caught: an older bridge sends none of them, and a card
// simply leaves out what it was not told rather than showing a wrong zero.
const nullableCount = z.number().int().nonnegative().nullable().catch(null);
export const CustomAgentSummarySchema = z.object({
  model: z.string().min(1).nullable().catch(null),
  toolCount: nullableCount,
  skillCount: nullableCount,
  subagentCount: nullableCount,
});
export type CustomAgentSummary = z.infer<typeof CustomAgentSummarySchema>;

// One file inside an agent folder: a prompt, not a payload. Same shape as a
// skill file, kept separate because the allowlist is narrower server-side.
const toAgentFile = (
  raw: Record<string, unknown>,
): { path: string; content: string; encoding: "utf-8" | "base64"; size?: number } => ({
  path: typeof raw.path === "string" ? raw.path : "",
  content: typeof raw.content === "string" ? raw.content : "",
  encoding: raw.encoding === "base64" ? "base64" : "utf-8",
  size: typeof raw.size === "number" ? raw.size : undefined,
});
const AgentFileSchema = z.record(z.string(), z.unknown()).transform(toAgentFile);
export type AgentFile = z.infer<typeof AgentFileSchema>;

// ---------------------------------------------------------------------------
// agent.yaml — a user-authored agent's spec, as the UI reads it. Mirrors
// `AgentSpec` / `SubAgentSpec` / `ToolRef` / `ModelSpec` in
// agents/harness/abstractions/agent_spec.py, but deliberately looser: the
// server is the validator (it reports issues by path), this only types the
// reads so a malformed field cannot crash a page.
//
//   * Every field is optional and fails open to "absent" (`.catch(undefined)`):
//     a missing field stays missing, so a spec passed back to the server (an
//     import, a duplicate) is not given defaults it never had. The optional
//     keys are intended here, so the `.catch`-makes-it-optional gotcha above
//     does not apply.
//   * `.passthrough()` everywhere: a key the UI does not know (a newer server
//     field) survives the parse and goes back out on a save that sends the spec.
//   * Lists keep the items that parse. A sub-agent that is not an object becomes
//     `{}` rather than being dropped: the server's issue paths
//     (`subagents.0.subagents.1.name`) are indices, and must stay aligned.
// ---------------------------------------------------------------------------
const specText = z.string().optional().catch(undefined);

/** A list of `item`s with the unparseable rows left out; a non-list is absent. */
const specList = <T extends z.ZodTypeAny>(item: T) =>
  z
    .array(z.unknown())
    .transform((rows) =>
      rows.flatMap((row) => {
        const parsed = item.safeParse(row);
        return parsed.success ? [parsed.data as z.output<T>] : [];
      }),
    )
    .optional()
    .catch(undefined);

/** A `{key: value}` map keeping only the entries whose value is a `T`. */
const specMap = <T extends z.ZodTypeAny>(value: T) =>
  z
    .record(z.string(), z.unknown())
    .transform((raw) =>
      Object.fromEntries(
        Object.entries(raw).flatMap(([key, v]) => {
          const parsed = value.safeParse(v);
          return parsed.success ? [[key, parsed.data as z.output<T>] as const] : [];
        }),
      ),
    )
    .optional()
    .catch(undefined);

// One entry of a `tools` list: an MCP tool (`server_id` + `tool_name`) or a
// native one (`native`). Which form it is stays the server's check.
const AgentToolRefSchema = z
  .object({ server_id: specText, tool_name: specText, native: specText })
  .passthrough();
export type AgentToolRef = z.infer<typeof AgentToolRefSchema>;

// `model`: the main model plus an older spec's per-sub-agent overrides by name.
const AgentModelSpecSchema = z
  .object({ main: specText, subagents: specMap(z.string()) })
  .passthrough();

// A sub-agent, recursively. Declared by hand because a `z.lazy` self-reference
// cannot be inferred; the index signature is what `.passthrough()` keeps.
export type AgentSubAgentSpec = {
  name?: string;
  description?: string;
  prompt?: string;
  model?: string;
  tools?: AgentToolRef[];
  subagents?: AgentSubAgentSpec[];
  [key: string]: unknown;
};
const AgentSubAgentSpecSchema: z.ZodType<AgentSubAgentSpec, unknown> = z
  .object({
    name: specText,
    description: specText,
    prompt: specText,
    model: specText,
    tools: specList(AgentToolRefSchema),
    subagents: z.lazy(() => specList(AgentSubAgentSpecSchema)),
  })
  .passthrough()
  .catch({});

// The whole document. Without the final `.catch` so the import result can tell
// "no spec" (null) from "an empty one"; `AgentSpecSchema` is the caught form.
const AgentSpecObjectSchema = z
  .object({
    id: specText,
    slug: specText,
    name: specText,
    version: specText,
    type: specText,
    description: specText,
    icon: specText,
    prompt: specText,
    // An object per the server's ModelSpec; a bare id string is still read.
    model: z.union([z.string(), AgentModelSpecSchema]).optional().catch(undefined),
    memory: z.boolean().optional().catch(undefined),
    tools: specList(AgentToolRefSchema),
    skills: specList(z.string()),
    subagents: specList(AgentSubAgentSpecSchema),
    // Tools gated behind approval by default, e.g. `{write_file: true}`.
    hitl: specMap(z.boolean()),
  })
  .passthrough();

// A spec that is not an object at all reads as an empty one.
export const AgentSpecSchema = AgentSpecObjectSchema.catch({});

// A user-authored agent's full definition. `spec` is the agent.yaml document,
// typed by `AgentSpecSchema` (fail-open, unknown keys kept).
export const CustomAgentDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  id: typeof raw.id === "string" ? raw.id : "",
  slug: typeof raw.slug === "string" ? raw.slug : "",
  name: typeof raw.name === "string" ? raw.name : "",
  description: typeof raw.description === "string" ? raw.description : "",
  icon: typeof raw.icon === "string" ? raw.icon : "",
  version: typeof raw.version === "string" ? raw.version : undefined,
  type: typeof raw.type === "string" ? raw.type : "deep agent",
  spec: AgentSpecSchema.parse(raw.spec),
  files: Array.isArray(raw.files)
    ? raw.files.map((f) => toAgentFile(f as Record<string, unknown>)).filter((f) => f.path)
    : [],
}));
export type CustomAgentDetail = z.infer<typeof CustomAgentDetailSchema>;

// One saved version of a user-authored agent (`/custom/{id}/versions`). `kind`
// is how it came to be: the first save, a later save, a restore of an older
// version (`restoredFrom`), or `baseline` — the agent as it was before history
// began. `changes` names the areas that save touched (details, instructions,
// model, tools, skills, team, files, settings). A row without a number is
// dropped: it could be neither shown in order nor opened.
const AGENT_VERSION_KINDS = ["created", "saved", "restored", "baseline"] as const;
type AgentVersionKind = (typeof AGENT_VERSION_KINDS)[number];

const toAgentVersionSummary = (raw: Record<string, unknown>) => {
  const no = raw.versionNo ?? raw.version_no;
  const from = raw.restoredFrom ?? raw.restored_from;
  const base = raw.basedOn ?? raw.based_on;
  const created = raw.createdAt ?? raw.created_at;
  return {
    versionNo: typeof no === "number" && Number.isInteger(no) ? no : 0,
    kind: ((AGENT_VERSION_KINDS as readonly string[]).includes(String(raw.kind))
      ? raw.kind
      : "saved") as AgentVersionKind,
    changes: Array.isArray(raw.changes)
      ? raw.changes.filter((c): c is string => typeof c === "string")
      : [],
    restoredFrom: typeof from === "number" ? from : null,
    basedOn: typeof base === "number" ? base : null,
    current: raw.current === true,
    createdAt: typeof created === "string" ? created : null,
  };
};
export type AgentVersionSummary = ReturnType<typeof toAgentVersionSummary>;

// The kept versions, newest first. `current` marks the agent as it is now: the
// newest, unless an older one was restored (a restore adds no version).
export const AgentVersionListSchema = z
  .array(z.unknown())
  .transform((rows) =>
    rows
      .map((row) => toAgentVersionSummary((row ?? {}) as Record<string, unknown>))
      .filter((row) => row.versionNo > 0),
  );

// One version in full: the summary plus that version's agent.yaml (`spec`,
// typed like CustomAgentDetail's) and every file it carried.
export const AgentVersionDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  ...toAgentVersionSummary(raw),
  spec: AgentSpecSchema.parse(raw.spec),
  files: Array.isArray(raw.files)
    ? raw.files.map((f) => toAgentFile((f ?? {}) as Record<string, unknown>)).filter((f) => f.path)
    : [],
}));
export type AgentVersionDetail = z.infer<typeof AgentVersionDetailSchema>;

// One problem with a definition, pinned to where it is: a dotted path into the
// spec (`subagents.0.subagents.1.name`), a file (`files[AGENT.md]`), or "" for
// the definition as a whole. A warning never blocks a save.
const AgentIssueSchema = z.object({
  path: z.string().catch(""),
  message: z.string().catch(""),
  severity: z.enum(["error", "warning"]).catch("error"),
});
export type AgentIssue = z.infer<typeof AgentIssueSchema>;

// Dry-run result. `valid` defaults false so a malformed response fails closed —
// the builder must never enable Save because validation returned nonsense.
// `issues` is absent from an older bridge; `errors` alone still reads.
export const CustomAgentValidationSchema = z.object({
  valid: z.boolean().catch(false),
  errors: z.array(z.string()).catch([]),
  issues: z.array(AgentIssueSchema).catch([]),
});
export type CustomAgentValidation = z.infer<typeof CustomAgentValidationSchema>;

// An uploaded agent.yaml, parsed and checked but never saved. `spec` is what
// the YAML became — set whenever it parsed, valid or not, so the builder can
// open it to fix — and `files` the prompt files to send with it.
export const CustomAgentImportResultSchema = CustomAgentValidationSchema.extend({
  spec: AgentSpecObjectSchema.nullable().catch(null),
  files: z
    .array(z.unknown())
    .catch([])
    .transform((rows) =>
      rows.map((f) => toAgentFile((f ?? {}) as Record<string, unknown>)).filter((f) => f.path),
    ),
});
export type CustomAgentImportResult = z.infer<typeof CustomAgentImportResultSchema>;

// A draft rendered as agent.yaml text (the builder's YAML view).
export const RenderedAgentYamlSchema = z.object({ yaml: z.string().catch("") });

// A model as the builder's labels and YAML help list it: a spec, its name, and
// the one a new agent starts on. Derived from the picker list (plan 47), which
// replaced the server's allowlist, so it is an app shape with no wire schema.
export type AgentModelOption = { id: string; label: string; default: boolean };

// The built-in tools every agent has, with how each one's approval behaves:
// `hitlDefault` (asks before anyone chooses), `locked` (can't be changed:
// `execute`), `gateable` (false for `ask_user`, itself a question), `mainOnly`
// (only the top-level agent has it).
// What a tool does, as the approval modes see it (plan 39). Unknown → the
// cautious answer, as the agents service gives a tool with no hints.
const ToolCategorySchema = z
  .enum(["read", "change", "destructive", "execute", "ux"])
  .catch("destructive");
export type ToolCategory = z.infer<typeof ToolCategorySchema>;

const BuiltinToolInfoSchema = z.object({
  name: z.string(),
  description: z.string().catch(""),
  group: z.string().catch(""),
  hitlDefault: z.boolean().catch(false),
  locked: z.boolean().catch(false),
  gateable: z.boolean().catch(true),
  mainOnly: z.boolean().catch(false),
  category: ToolCategorySchema,
});
export const BuiltinToolInfoListSchema = z.array(BuiltinToolInfoSchema).catch([]);
export type BuiltinToolInfo = z.infer<typeof BuiltinToolInfoSchema>;

// ---------------------------------------------------------------------------
// Agent long-term memory (snake_case wire → camelCase app)
// ---------------------------------------------------------------------------
const toMemorySummary = (raw: Record<string, unknown>) => ({
  name: String(raw.name ?? ""),
  summary: typeof raw.summary === "string" ? raw.summary : "",
  createdAt: (raw.createdAt ?? raw.created_at ?? null) as string | null,
  updatedAt: (raw.updatedAt ?? raw.updated_at ?? null) as string | null,
  sourceConversationId: (raw.sourceConversationId ?? raw.source_conversation_id ?? null) as
    string | null,
});

const MemorySummarySchema = z.record(z.string(), z.unknown()).transform(toMemorySummary);
export const MemorySummaryListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((rows) => rows.map((row) => toMemorySummary(row as Record<string, unknown>)));
export type MemorySummary = z.infer<typeof MemorySummarySchema>;

export const MemoryDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  ...toMemorySummary(raw),
  content: typeof raw.content === "string" ? raw.content : "",
}));
export type MemoryDetail = z.infer<typeof MemoryDetailSchema>;

// ---------------------------------------------------------------------------
// Per-agent tools (an agent's page) — GET/POST /v1/agents/{user}/{slug}/tools
// ---------------------------------------------------------------------------
export const AgentToolRowSchema = z.object({
  key: z.string(),
  name: z.string(),
  description: z.string().catch(""),
  // "builtin" tools are prebuilt and always present; only their approval is
  // configurable. "mcp" tools are configurable on both axes.
  kind: z.enum(["builtin", "mcp"]).catch("mcp"),
  // Display grouping: a builtin's family, or the MCP server id.
  group: z.string().catch("mcp"),
  category: ToolCategorySchema,
  declared: z.boolean().catch(true),
  available: z.boolean().catch(true),
  unavailableReason: z.string().nullable().catch(null),
  enabled: z.boolean(),
  approval: z.boolean().catch(false),
  approvalLocked: z.boolean().catch(false),
  // An MCP row: whether its server is in the user's Plugins (plan 39). `false`
  // means the agent's definition lists the server, so it loads anyway (Q6).
  // Null for built-ins — and from an older bridge that does not send it.
  serverInstalled: z.boolean().nullable().catch(null),
  // Plan 46: a tool of an MCP server the user added in Plugins. `group` is then
  // the server's display name and `serverId` its id (`r-…` for a remote one).
  // Absent (or null) on every other row, so these keys stay optional — an
  // older bridge sends none of them. (The bridge also mirrors the server's
  // `trusted` flag; nothing here reads it — trust plays no part in approvals.)
  serverId: z.string().nullish().catch(undefined),
  serverKind: z.enum(["catalogue", "remote"]).nullish().catch(undefined),
});
export const AgentToolsResponseSchema = z.object({
  agentSlug: z.string(),
  tools: z.array(AgentToolRowSchema).catch([]),
});
export type AgentToolRow = z.infer<typeof AgentToolRowSchema>;
export type AgentToolsResponse = z.infer<typeof AgentToolsResponseSchema>;

// ---------------------------------------------------------------------------
// Plugins → MCP servers (plan 46) — /v1/plugins/{user}/mcp-servers[...]
// The user's own servers (catalogue picks and custom remote URLs), the
// catalogue to add from, a connection test, the universal `mcp.json` view and
// its review. Wire shapes only (snake_case, every field defaulted): the
// camelCase app types live in types/plugins.ts and the mapping in
// api/plugins.ts. A malformed server, tool or entry is dropped, never the
// whole list. No response ever carries a secret value: a saved key is at most
// a 4-character hint, and only inside the fresh-sign-in window.
// ---------------------------------------------------------------------------
/**
 * The rows of `value` that parse as `item`; anything that is not a list —
 * a missing key included — is empty. (`z.unknown().transform` would fail a
 * missing key in Zod 4: the `.catch([])` is what lets it default.)
 */
const keepParsed = <T extends z.ZodTypeAny>(item: T) =>
  z
    .array(z.unknown())
    .catch([])
    .transform((rows) =>
      rows.flatMap((row) => {
        const parsed = item.safeParse(row);
        return parsed.success ? [parsed.data as z.output<T>] : [];
      }),
    );

const nullableString = z.string().nullable().catch(null);
const stringList = keepParsed(z.string());

const McpTransportWireSchema = z.enum(["streamable_http", "sse"]).nullable().catch(null);

const McpToolWireSchema = z.object({
  name: z.string().min(1),
  description: z.string().catch(""),
  read_only: z.boolean().catch(false),
  // Unknown → destructive: the cautious reading of a tool's access.
  destructive: z.boolean().catch(true),
  // Our rule for a reviewed connector's tool; missing or unknown reads as not reviewed.
  rule: z.enum(["read", "write", "guarded"]).nullable().catch(null),
});
export type McpToolWire = z.output<typeof McpToolWireSchema>;

// How a catalogue server takes the user's own key (never the key). Missing or
// malformed reads as null: no key is offered.
const McpKeyWireSchema = z
  .object({ header: nullableString, optional: z.boolean().catch(false), url: nullableString })
  .nullable()
  .catch(null);

export const McpServerWireSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["catalogue", "remote"]).catch("remote"),
  catalogue_id: nullableString,
  name: z.string().catch(""),
  url: nullableString,
  transport: McpTransportWireSchema,
  auth_type: z.enum(["none", "token", "header", "oauth"]).catch("none"),
  auth_header: nullableString,
  enabled: z.boolean().catch(false),
  trusted: z.boolean().catch(false),
  // A web search server (its results get source citations). Missing or
  // malformed reads as false: never claim citations the bridge did not.
  web_search: z.boolean().catch(false),
  // Unknown health is "not runnable" on the bridge; the page shows it as unchecked.
  health: z
    .enum(["unknown", "ok", "auth_required", "unreachable", "blocked", "changed"])
    .catch("unknown"),
  last_checked_at: nullableString,
  last_error_code: nullableString,
  tools: keepParsed(McpToolWireSchema),
  secret: z
    .object({
      state: z.enum(["saved", "missing"]).catch("missing"),
      hint: nullableString,
      created_at: nullableString,
      last_used_at: nullableString,
      uses_today: z.number().nullable().catch(null),
    })
    .nullable()
    .catch(null),
  oauth: z
    .object({
      state: z.enum(["connected", "connect_needed", "reconnect_needed"]).catch("connect_needed"),
      account: nullableString,
      access: z.enum(["read", "write"]).nullable().catch(null),
    })
    .nullable()
    .catch(null),
  pending_tool_change: z
    .object({ added: stringList, removed: stringList, changed: stringList })
    .nullable()
    .catch(null),
  key: McpKeyWireSchema,
  // The site whose icon is the server's logo (fetched by the bridge's icon proxy).
  logo_host: nullableString,
  // Plan 51: the tools switched off for every agent (the server's own names),
  // and the last good test's response time. Missing reads as none off / unmeasured.
  disabled_tools: stringList,
  last_latency_ms: z.number().int().nonnegative().nullable().catch(null),
  // Only on the answer to a catalogue add that replaced a server added by URL.
  replaced: z
    .object({
      server_id: z.string(),
      key_carried: z.boolean().catch(false),
      key_required: z.boolean().catch(false),
    })
    .nullable()
    .catch(null),
});
export type McpServerWire = z.output<typeof McpServerWireSchema>;

/** The catalogue filter's kinds, as the bridge sends them (migration 0076). */
export const MCP_CATALOGUE_CATEGORIES = [
  "docs",
  "search",
  "dev",
  "data",
  "observability",
  "productivity",
  "comms",
  "content",
  "image",
  "video",
  "audio",
  "3d",
  "finance",
  "automation",
  "maps",
] as const;

const McpCatalogueEntryWireSchema = z.object({
  id: z.string().min(1),
  kind: z.literal("vendor_remote").catch("vendor_remote"),
  name: z.string().catch(""),
  description: z.string().catch(""),
  logo: nullableString,
  url: nullableString,
  auth_type: z.enum(["none", "token", "oauth"]).catch("none"),
  tools_hint: stringList,
  web_search: z.boolean().catch(false),
  key: McpKeyWireSchema,
  logo_host: nullableString,
  // The catalogue filter's kind; an unknown one reads as code.
  category: z.enum(MCP_CATALOGUE_CATEGORIES).catch("dev"),
  added: z.boolean().catch(false),
  // The user's server at the entry's address, and whether it is one added by URL.
  added_server_id: nullableString,
  added_by_url: z.boolean().catch(false),
  // Plan 51: the tools the server lists before it is added (seeded from its
  // own keyless list, never from a user's server); empty when unknown.
  tools_preview: keepParsed(McpToolWireSchema),
  // Plan 53: the access levels a connector offers, and whether it can be connected here.
  access_levels: z.array(z.enum(["read", "write"])).catch([]),
  access_by_sign_in: z.boolean().catch(false),
  // Whether we reviewed its tools, and the provider's page for picking repositories (GitHub).
  reviewed: z.boolean().catch(false),
  repositories_url: nullableString,
  ends_at_provider: z.boolean().default(true),
  available: z.boolean().catch(true),
});
export type McpCatalogueEntryWire = z.output<typeof McpCatalogueEntryWireSchema>;

/** What the agents did with a connector: the tool and where, never what it sent or read. */
export const ConnectorActivityWireSchema = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      tool: z.string(),
      calls: z.number(),
      errors: z.number(),
      at: z.string(),
      conversation_id: z.string().nullable(),
      conversation_title: z.string().nullable(),
    }),
  ),
});

export const McpServersResponseWireSchema = z.object({
  servers: keepParsed(McpServerWireSchema),
  catalogue: keepParsed(McpCatalogueEntryWireSchema),
  // Whether the fresh-sign-in window is open (hints and dates are sent only then).
  secrets_window: z.boolean().catch(false),
});

export const MCP_TEST_ERROR_CODES = [
  "unreachable",
  "address_not_allowed",
  "sign_in_failed",
  "oauth_required",
  "not_mcp",
  "too_many_tools",
  "bad_tool_names",
  "timeout",
] as const;

export const McpTestResultWireSchema = z.object({
  ok: z.boolean().catch(false),
  // An unknown code reads as "unreachable": a failure the page can still word.
  error_code: z.enum(MCP_TEST_ERROR_CODES).nullable().catch("unreachable"),
  transport: McpTransportWireSchema,
  tools: keepParsed(McpToolWireSchema),
  // Plan 51: how long the probe took, and (an unsaved test sent with no
  // credential) how the server signs in. Unknown reads as null: no guess.
  latency_ms: z.number().int().nonnegative().nullable().catch(null),
  auth_hint: z.enum(["none", "oauth", "key"]).nullable().catch(null),
});

export const McpConfigViewWireSchema = z.object({
  json: z.string(),
  variables: keepParsed(
    z.object({
      name: z.string().min(1),
      server_id: z.string().catch(""),
      state: z.enum(["saved", "missing"]).catch("missing"),
      hint: nullableString,
      last_used_at: nullableString,
    }),
  ),
});

export const McpConfigPreviewWireSchema = z.object({
  changes: keepParsed(
    z.object({
      server: z.string().min(1),
      action: z.enum(["add", "change", "remove"]),
      notes: stringList,
    }),
  ),
  errors: keepParsed(
    z.object({
      line: z.number().int().nullable().catch(null),
      message: z.string().min(1),
    }),
  ),
  needs_variables: stringList,
  needs_step_up: z.boolean().catch(false),
});

export const McpOAuthStartWireSchema = z.object({
  // Only an https URL may become a popup's location: a `javascript:` value from
  // a compromised response must never be navigated to.
  authorize_url: z.string().regex(/^https:\/\/[^\s]+$/),
});

// ---------------------------------------------------------------------------
// The browser's clock context, sent with every run start: its IANA time zone
// and language tag, so the agent states the user's local date and time (the
// time itself is the server's). Hints only: a value that does not fit the
// shape is left out here, and the bridge re-checks the zone against the real
// IANA list and ignores anything it does not know.
// ---------------------------------------------------------------------------
const optionalHint = (schema: z.ZodString) => schema.optional().catch(undefined);
export const ClientClockSchema = z.object({
  timeZone: optionalHint(z.string().max(64).regex(/^[A-Za-z][A-Za-z0-9_+-]*(?:\/[A-Za-z0-9_+-]+)*$/)),
  locale: optionalHint(z.string().max(35).regex(/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/)),
});
export type ClientClock = z.infer<typeof ClientClockSchema>;

// ---------------------------------------------------------------------------
// Reasoning-effort levels (the composer's run settings). Which levels a model
// takes is a fact of the model catalogue (plan 47 §3.10), read from the
// picker list (`GET /v1/providers/{user}/models`).
// ---------------------------------------------------------------------------
// Every level any provider names today (models.dev's vocabulary): "none" turns
// reasoning off on the models that allow it, "max" is Anthropic's top level.
const EFFORT_LEVELS = ["none", "minimal", "low", "medium", "high", "xhigh", "max"] as const;
const EffortLevelSchema = z.enum(EFFORT_LEVELS);
export type EffortLevel = z.infer<typeof EffortLevelSchema>;

/** A known effort level, or null for anything else (an unknown level is dropped, never sent). */
export const toEffortLevel = (value: unknown): EffortLevel | null => {
  const parsed = EffortLevelSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** Known levels in the server's order, each once; anything else is dropped (levels are never guessed). */
const toEffortLevels = (value: unknown): EffortLevel[] => {
  const levels: EffortLevel[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    const level = toEffortLevel(item);
    if (level && !levels.includes(level)) levels.push(level);
  }
  return levels;
};

// ---------------------------------------------------------------------------
// LLM providers and per-user model keys (plan 47 §5, bridge → UI). The bridge
// already speaks camelCase on this edge, so the schemas are the app shapes.
// No response ever carries a key: `keyHint` is at most its last characters,
// and only inside the fresh-sign-in window.
// ---------------------------------------------------------------------------
const PROVIDER_STATES = [
  "not_configured",
  "configured",
  "validated",
  "active",
  "inactive",
  "broken",
] as const;
export type ProviderState = (typeof PROVIDER_STATES)[number];

const nullableText = z.string().nullable().catch(null);

// Where a custom server's model got its context window: the server's own
// `/models` answer, a models.dev match on the model id, or the user's entry.
const CONTEXT_SOURCES = ["server", "models.dev", "user"] as const;

// One model a user's custom server listed at its last test (plan 47 §3.12). A
// model without a known context window is not offered until the user enters one.
const CustomServerModelSchema = z.object({
  id: z.string().min(1),
  contextWindow: z.number().int().positive().nullable().catch(null),
  contextSource: z.enum(CONTEXT_SOURCES).nullable().catch(null),
});
export type CustomServerModel = z.output<typeof CustomServerModelSchema>;

export const ProviderSchema = z.object({
  id: z.string().min(1),
  name: z.string().catch(""),
  // `custom`: an OpenAI-compatible server the user added themselves (`endpoint:custom-…`).
  kind: z.enum(["builtin", "endpoint", "custom"]).catch("builtin"),
  needsKey: z.boolean().catch(true),
  // An unknown state reads as "not set up": the one state that offers nothing
  // but Set up, so a newer bridge can never make the UI claim a provider works.
  state: z.enum(PROVIDER_STATES).catch("not_configured"),
  brokenReason: nullableText,
  validatedAt: nullableText,
  lastCheckedAt: nullableText,
  modelCount: z.number().int().nonnegative().catch(0),
  keyHint: nullableText,
  createdAt: nullableText,
  // Optional keys from here on, so a provider an older bridge sends still reads as one.
  // Anthropic only: the workspace a key that is not scoped to one runs in
  // (not a secret, so it is shown and prefilled).
  workspaceId: nullableText.optional(),
  // Custom servers only (null for every other kind).
  baseUrl: nullableText.optional(),
  baseUrlHost: nullableText.optional(),
  // A malformed entry is dropped, never the whole list.
  serverModels: z
    .array(z.unknown())
    .nullable()
    .catch(null)
    .transform((items) =>
      items === null
        ? null
        : items.flatMap((item) => {
            const parsed = CustomServerModelSchema.safeParse(item);
            return parsed.success ? [parsed.data] : [];
          }),
    )
    .optional(),
});
export type Provider = z.output<typeof ProviderSchema>;

export const ProvidersResponseSchema = z.object({
  providers: z.array(ProviderSchema).catch([]),
});

/** A count the catalogue gives (tokens, dimensions): a positive whole number, else null. */
const toPositiveCount = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.round(value) : null;

// One model a user may pick, with the catalogue's facts. Transform style so
// every output key is present and the effort pair stays consistent: a default
// the levels do not hold is no default.
const toProviderModel = (raw: Record<string, unknown>) => {
  const spec = typeof raw.spec === "string" ? raw.spec : "";
  const effortLevels = toEffortLevels(raw.effortLevels);
  const defaultEffort = toEffortLevel(raw.defaultEffort);
  return {
    spec,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : spec,
    contextWindow: toPositiveCount(raw.contextWindow),
    maxOutput: toPositiveCount(raw.maxOutput),
    reasoning: raw.reasoning === true,
    effortLevels,
    defaultEffort: defaultEffort && effortLevels.includes(defaultEffort) ? defaultEffort : null,
    inputs: Array.isArray(raw.inputs)
      ? raw.inputs.filter((item): item is string => typeof item === "string")
      : [],
    releaseDate: typeof raw.releaseDate === "string" && raw.releaseDate ? raw.releaseDate : null,
    // The one model everything new starts on (Claude when Anthropic is on): the bridge picks it.
    default: raw.default === true,
  };
};
export const ProviderModelSchema = z.record(z.string(), z.unknown()).transform(toProviderModel);
export type ProviderModel = z.output<typeof ProviderModelSchema>;

const ProviderModelGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().catch(""),
  // A model without a spec cannot be picked or saved: dropped here.
  models: z
    .array(ProviderModelSchema)
    .catch([])
    .transform((models) => models.filter((model) => model.spec)),
});
export type ProviderModelGroup = z.output<typeof ProviderModelGroupSchema>;

export const ProviderModelsResponseSchema = z.object({
  providers: z.array(ProviderModelGroupSchema).catch([]),
});

// The user's embedding model for conversation search (plan 47 phase 4):
// chosen by the bridge when OpenAI or Google turns on, changeable in Settings
// → Personalization → Memory. `providers` are the models it can be changed to.
const EMBEDDING_MODEL_STATES = [
  "unset",
  "ready",
  "provider_inactive",
  "provider_broken",
  "model_unavailable",
] as const;

const EmbeddingModelOptionSchema = z.object({
  spec: z.string().min(1),
  name: z.string().catch(""),
  dimensions: z.unknown().transform(toPositiveCount),
  releaseDate: nullableText,
});

const EmbeddingModelGroupSchema = z.object({
  id: z.string().min(1),
  name: z.string().catch(""),
  // A malformed option is dropped, never the whole group.
  models: z
    .array(z.unknown())
    .catch([])
    .transform((items) =>
      items.flatMap((item) => {
        const parsed = EmbeddingModelOptionSchema.safeParse(item);
        return parsed.success ? [{ ...parsed.data, name: parsed.data.name.trim() || parsed.data.spec }] : [];
      }),
    ),
});

export const EmbeddingModelChoiceSchema = z.object({
  spec: nullableText,
  provider: nullableText,
  state: z.enum(EMBEDDING_MODEL_STATES).catch("unset"),
  pendingMessages: z.number().int().nonnegative().catch(0),
  providers: z
    .array(EmbeddingModelGroupSchema)
    .catch([])
    .transform((groups) => groups.filter((group) => group.models.length > 0)),
});
export type EmbeddingModelChoice = z.output<typeof EmbeddingModelChoiceSchema>;

const MODEL_SLOT_REASONS = ["provider_inactive", "provider_broken", "model_unavailable"] as const;
export type ModelSlotReason = (typeof MODEL_SLOT_REASONS)[number];

const AgentModelSlotSchema = z.object({
  slot: z.string().min(1),
  label: z.string().catch(""),
  defaultSpec: nullableText,
  spec: nullableText,
  effectiveSpec: nullableText,
  provider: nullableText,
  available: z.boolean().catch(false),
  reason: z.enum(MODEL_SLOT_REASONS).nullable().catch(null),
});
export type AgentModelSlot = z.output<typeof AgentModelSlotSchema>;

export const AgentModelChoiceSchema = z.object({
  slots: z.array(AgentModelSlotSchema).catch([]),
  // Missing reads as runnable: the run-start check is the bridge's, and a
  // malformed answer must not lock the user out of an agent the bridge allows.
  runnable: z.boolean().catch(true),
});
export type AgentModelChoice = z.output<typeof AgentModelChoiceSchema>;

// What a model-backed route answers when a provider the run needs is not
// usable (`409 provider_inactive` / `provider_key_invalid`, `428
// provider_key_missing`): the `detail` object of the error.
export const PROVIDER_BLOCK_CODES = [
  "provider_inactive",
  "provider_key_invalid",
  "provider_key_missing",
] as const;
export const ProviderBlockDetailSchema = z.object({
  code: z.enum(PROVIDER_BLOCK_CODES),
  providers: z.array(z.string()).catch([]),
  agentId: nullableText,
});

// ---------------------------------------------------------------------------
// Catalog suggestions — { suggestions: string[] } → filtered string[]
// ---------------------------------------------------------------------------
export const SuggestionsSchema = z
  .object({ suggestions: z.array(z.unknown()).catch([]) })
  .catch({ suggestions: [] })
  .transform((data) =>
    data.suggestions.filter(
      (value): value is string => typeof value === "string" && value.trim().length > 0,
    ),
  );

// ---------------------------------------------------------------------------
// Attachment preview token (DOCX) — accept camel or snake, default safely.
// ---------------------------------------------------------------------------
export const DocxPreviewTokenSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  token: typeof raw.token === "string" ? raw.token : "",
  expiresIn: Number.isFinite(raw.expiresIn)
    ? Number(raw.expiresIn)
    : Number.isFinite(raw.expires_in)
      ? Number(raw.expires_in)
      : 0,
}));
export type DocxPreviewTokenResponse = z.infer<typeof DocxPreviewTokenSchema>;

// ---------------------------------------------------------------------------
// The Artifacts page (plan 44): the user's files across conversations, one
// keyset page at a time. Metadata only — the bytes go through the existing
// download / preview routes. Field-whitelisted like every transform here: a new
// wire field is dropped until it is added below. A row without the ids those
// routes need (attachment, blob, conversation, message) is dropped, not shown
// broken.
// ---------------------------------------------------------------------------
const USER_FILE_KINDS = ["input", "output"] as const;
const USER_FILE_TYPES = ["pdf", "doc", "sheet", "slides", "image", "text", "other"] as const;
export type UserFileKind = (typeof USER_FILE_KINDS)[number];
export type UserFileType = (typeof USER_FILE_TYPES)[number];

const toFileText = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

const toUserFile = (raw: Record<string, unknown>) => ({
  attachmentId: toFileText(raw.attachmentId) ?? "",
  blobId: toFileText(raw.blobId) ?? "",
  fileName: toFileText(raw.fileName) ?? "file",
  mime: toFileText(raw.mime) ?? "",
  size: Number.isFinite(raw.size) ? Math.max(0, Number(raw.size)) : null,
  kind: (raw.kind === "output" ? "output" : "input") as UserFileKind,
  type: ((USER_FILE_TYPES as readonly unknown[]).includes(raw.type)
    ? raw.type
    : "other") as UserFileType,
  conversationId: toFileText(raw.conversationId) ?? "",
  conversationTitle: toFileText(raw.conversationTitle),
  messageId: toFileText(raw.messageId) ?? "",
  createdAt: toFileText(raw.createdAt) ?? "",
  presented: raw.presented === true,
  title: toFileText(raw.title),
  summary: toFileText(raw.summary),
  // The presented virtual path of a generated file (plan 44, Phase 4.1): which
  // canvas document an output row opens. Null for uploads and older rows.
  sourcePath: toFileText(raw.sourcePath ?? raw.source_path),
});

export const UserFilesPageSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  items: (Array.isArray(raw.items) ? raw.items : [])
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map(toUserFile)
    .filter((file) => file.attachmentId && file.blobId && file.conversationId && file.messageId),
  nextCursor: toFileText(raw.nextCursor),
}));
export type UserFilesPage = z.infer<typeof UserFilesPageSchema>;
export type UserFile = UserFilesPage["items"][number];

/**
 * A workbook's grid snippet from the bridge's thumbnail route (`kind=grid`):
 * its first sheet's top-left corner, at most 8 rows × 5 cells of short text.
 * Validated strictly, bounds included — a reply past them fails, and the
 * card keeps its icon tile.
 */
export const SheetGridSchema = z
  .object({ rows: z.array(z.array(z.string().max(40)).max(5)).max(8) })
  .strip();
export type SheetGrid = z.infer<typeof SheetGridSchema>;

// ---------------------------------------------------------------------------
// Canvas documents (plan 44, Phase 4.1): a presented `.md` file under
// `/conversation/output/` with versions, each written by the agent or the user.
// The bridge answers snake_case (its pass-through of the agents service); the
// camelCase spelling is read too, so an aliasing bridge model changes nothing.
// Field-whitelisted like every transform here. A version without its markdown
// or its number is a contract break: it fails loudly in development (and in
// CI) rather than opening an empty document.
// ---------------------------------------------------------------------------
const CANVAS_DOCUMENT_AUTHORS = ["agent", "user"] as const;
export type CanvasDocumentAuthor = (typeof CANVAS_DOCUMENT_AUTHORS)[number];

/** A wire field under its snake_case name, or its camelCase alias. */
const wireField = (raw: Record<string, unknown>, snake: string, camel: string): unknown =>
  raw[snake] ?? raw[camel];

const toCanvasAuthor = (value: unknown): CanvasDocumentAuthor =>
  value === "user" ? "user" : "agent";

const toCanvasCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;

const toCanvasVersionNo = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) && value > 0 ? value : null;

/** The file name of a virtual path (`/conversation/output/a/brief.md` → `brief.md`). */
const canvasName = (raw: Record<string, unknown>, path: string): string =>
  toFileText(raw.name) ?? path.slice(path.lastIndexOf("/") + 1);

const toCanvasDocumentSummary = (raw: Record<string, unknown>) => {
  const path = toFileText(raw.path) ?? "";
  return {
    path,
    name: canvasName(raw, path),
    version: toCanvasVersionNo(raw.version) ?? 0,
    author: toCanvasAuthor(raw.author),
    updatedAt: toFileText(wireField(raw, "updated_at", "updatedAt")) ?? "",
    sizeBytes: toCanvasCount(wireField(raw, "size_bytes", "sizeBytes")),
  };
};

/** `{"documents": [...]}`: the conversation's canvas documents, latest version each, newest first. */
export const CanvasDocumentListSchema = z.record(z.string(), z.unknown()).transform((raw) =>
  (Array.isArray(raw.documents) ? raw.documents : [])
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map(toCanvasDocumentSummary)
    .filter((doc) => doc.path && doc.version > 0),
);
export type CanvasDocumentSummary = z.output<typeof CanvasDocumentListSchema>[number];

const toCanvasVersionMeta = (raw: Record<string, unknown>) => ({
  version: toCanvasVersionNo(raw.version) ?? 0,
  author: toCanvasAuthor(raw.author),
  baseVersion: toCanvasVersionNo(wireField(raw, "base_version", "baseVersion")),
  createdAt: toFileText(wireField(raw, "created_at", "createdAt")) ?? "",
  sizeBytes: toCanvasCount(wireField(raw, "size_bytes", "sizeBytes")),
});

/** `{"path", "versions": [...]}`: every version of one document, newest first. */
export const CanvasDocumentVersionsSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  path: toFileText(raw.path) ?? "",
  versions: (Array.isArray(raw.versions) ? raw.versions : [])
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map(toCanvasVersionMeta)
    .filter((meta) => meta.version > 0),
}));
export type CanvasDocumentVersionMeta = z.output<
  typeof CanvasDocumentVersionsSchema
>["versions"][number];

/** One version with its markdown: the latest (`/documents/latest`) or version n. */
export const CanvasDocumentVersionSchema = z
  .record(z.string(), z.unknown())
  .superRefine((raw, ctx) => {
    if (typeof raw.content !== "string") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content"], message: "content must be a string" });
    }
    if (toCanvasVersionNo(raw.version) === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: "version must be a positive integer" });
    }
    if (!toFileText(raw.path)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["path"], message: "path is required" });
    }
  })
  .transform((raw) => {
    const path = toFileText(raw.path) ?? "";
    return {
      path,
      name: canvasName(raw, path),
      ...toCanvasVersionMeta(raw),
      content: typeof raw.content === "string" ? raw.content : "",
    };
  });
export type CanvasDocumentVersion = z.output<typeof CanvasDocumentVersionSchema>;

/**
 * `201 {"path", "version", "created_at"}`: the user's save became version n
 * (plan 44, Phase 4.2). Without a version number the save cannot be the new
 * base of the next one, so a missing number is a contract break.
 */
export const CanvasDocumentSavedSchema = z
  .record(z.string(), z.unknown())
  .superRefine((raw, ctx) => {
    if (toCanvasVersionNo(raw.version) === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["version"], message: "version must be a positive integer" });
    }
  })
  .transform((raw) => ({
    path: toFileText(raw.path) ?? "",
    version: toCanvasVersionNo(raw.version) ?? 0,
    createdAt: toFileText(wireField(raw, "created_at", "createdAt")) ?? "",
  }));
export type CanvasDocumentSaved = z.output<typeof CanvasDocumentSavedSchema>;

/**
 * The 409 `detail` of a save whose base is no longer the latest:
 * `{"code": "stale_base", "message", "current_version", "current_content"}`.
 * Strict on the fields the conflict dialog needs — without the latest text
 * there is nothing to compare the user's against, and the save stays failed.
 */
export const CanvasStaleBaseSchema = z
  .object({
    code: z.literal("stale_base"),
    current_version: z.number().int().positive(),
    current_content: z.string(),
  })
  .passthrough()
  .transform((raw) => ({
    currentVersion: raw.current_version,
    currentContent: raw.current_content,
  }));
export type CanvasStaleBase = z.output<typeof CanvasStaleBaseSchema>;

/**
 * A document's pending suggestion set (plan 44, Phase 4.6): the user's
 * suggestions, kept as the PROPOSED full markdown (every suggestion accepted)
 * on the version they were made on. `{"path", "baseVersion", "content",
 * "updatedAt"}`; one set per document. Without its base version or its text
 * the set cannot be drawn over anything, so both are a contract break.
 */
export const CanvasDocumentSuggestionSchema = z
  .record(z.string(), z.unknown())
  .superRefine((raw, ctx) => {
    if (typeof raw.content !== "string") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["content"], message: "content must be a string" });
    }
    if (toCanvasVersionNo(wireField(raw, "base_version", "baseVersion")) === null) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["baseVersion"], message: "baseVersion must be a positive integer" });
    }
  })
  .transform((raw) => ({
    path: toFileText(raw.path) ?? "",
    baseVersion: toCanvasVersionNo(wireField(raw, "base_version", "baseVersion")) ?? 0,
    content: typeof raw.content === "string" ? raw.content : "",
    updatedAt: toFileText(wireField(raw, "updated_at", "updatedAt")) ?? "",
  }));
export type CanvasDocumentSuggestion = z.output<typeof CanvasDocumentSuggestionSchema>;

// ---------------------------------------------------------------------------
// Canvas comments (plan 44, Phase 4.4): threads on a passage of a document and
// their replies, one level deep. The bridge answers camelCase; the snake_case
// spelling is read too, like the documents above. A comment without its id or
// body is a contract break (it could never be replied to, resolved or shown),
// so it fails loudly in development and is dropped from a list in production.
// ---------------------------------------------------------------------------
/** The bounds of a comment (the bridge's): a thread's quote, its context, a body. */
export const CANVAS_COMMENT_LIMITS = {
  quote: 2000,
  context: 200,
  body: 4000,
} as const;

const toCommentAnchor = (value: unknown) => {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const quote = typeof raw.quote === "string" ? raw.quote : "";
  if (!quote) return null;
  return {
    quote,
    prefix: typeof raw.prefix === "string" ? raw.prefix : "",
    suffix: typeof raw.suffix === "string" ? raw.suffix : "",
  };
};

const toCanvasComment = (raw: Record<string, unknown>) => {
  const resolvedBy = wireField(raw, "resolved_by", "resolvedBy");
  return {
    id: toFileText(raw.id) ?? "",
    path: toFileText(raw.path) ?? "",
    version: toCanvasVersionNo(raw.version) ?? 0,
    parentId: toFileText(wireField(raw, "parent_id", "parentId")),
    anchor: toCommentAnchor(raw.anchor),
    body: typeof raw.body === "string" ? raw.body : "",
    author: toCanvasAuthor(raw.author),
    status: raw.status === "resolved" ? ("resolved" as const) : ("open" as const),
    resolvedBy:
      resolvedBy === "user" || resolvedBy === "agent" ? (resolvedBy as CanvasDocumentAuthor) : null,
    resolutionNote: toFileText(wireField(raw, "resolution_note", "resolutionNote")),
    createdAt: toFileText(wireField(raw, "created_at", "createdAt")) ?? "",
    updatedAt: toFileText(wireField(raw, "updated_at", "updatedAt")) ?? "",
  };
};

/** One comment (`201` of a create, `200` of a change). */
export const CanvasCommentSchema = z
  .record(z.string(), z.unknown())
  .superRefine((raw, ctx) => {
    if (!toFileText(raw.id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["id"], message: "id is required" });
    }
    if (typeof raw.body !== "string") {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["body"], message: "body must be a string" });
    }
  })
  .transform(toCanvasComment);
export type CanvasComment = z.output<typeof CanvasCommentSchema>;
export type CanvasCommentAnchor = NonNullable<CanvasComment["anchor"]>;

/** `{"comments": [...]}`: a document's threads and replies, oldest first, resolved ones too. */
export const CanvasCommentListSchema = z.record(z.string(), z.unknown()).transform((raw) =>
  (Array.isArray(raw.comments) ? raw.comments : [])
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === "object")
    .map(toCanvasComment)
    // A thread without its anchor, or a reply without its thread, can't be placed.
    .filter((comment) => comment.id && (comment.parentId !== null || comment.anchor !== null)),
);


// ---------------------------------------------------------------------------
// Workspace search results
// ---------------------------------------------------------------------------
export type WorkspaceSearchResultKind = "conversation" | "message" | "file" | "agent";

const SEARCH_KINDS: readonly WorkspaceSearchResultKind[] = [
  "conversation",
  "message",
  "file",
  "agent",
];

export type WorkspaceSearchResult = {
  kind: WorkspaceSearchResultKind;
  id: string;
  conversationId?: string | null;
  agentId?: string | null;
  title: string;
  subtitle?: string | null;
  snippet?: string | null;
  updatedAt?: string | Date | null;
};

const toWorkspaceSearchResult = (raw: Record<string, unknown>): WorkspaceSearchResult => ({
  kind: SEARCH_KINDS.includes(raw.kind as WorkspaceSearchResultKind)
    ? (raw.kind as WorkspaceSearchResultKind)
    : "conversation",
  id: typeof raw.id === "string" ? raw.id : "",
  conversationId: (raw.conversationId ?? raw.conversation_id ?? null) as string | null,
  agentId: (raw.agentId ?? raw.agent_id ?? null) as string | null,
  title: typeof raw.title === "string" ? raw.title : "",
  subtitle: (raw.subtitle ?? null) as string | null,
  snippet: (raw.snippet ?? null) as string | null,
  updatedAt: (raw.updatedAt ?? raw.updated_at ?? null) as string | Date | null,
});
export const WorkspaceSearchResultListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((rows) => rows.map((row) => toWorkspaceSearchResult(row as Record<string, unknown>)));

// ---------------------------------------------------------------------------
// Usage (Settings → Usage tab, plan 33) — camelCase wire, defaulted per field
// ---------------------------------------------------------------------------
// Every page of the tab: the Overview, the conversation list and one
// conversation, the agent list and one agent. Transform-style like the rest of
// this file: a missing or malformed field becomes a safe default (0, null, [])
// rather than failing the page, and enums fall back to their neutral value.
export type UsageWindow = {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  aiMessages: number;
  cachedInputTokens: number;
  reasoningTokens: number;
  modelMs: number;
  modelCalls: number;
  toolCalls: number;
  /** Answers that recorded call counts and model time — the ratio denominators. */
  detailedAnswers: number;
  detailedInputTokens: number;
  /** Estimated cost in micro-USD of the priced calls (plan 41); 0 before pricing. */
  costMicros: number;
  /** Calls whose model has no price — their cost is missing, not zero. */
  unpricedCalls: number;
  /** Calls the model ended at its output limit (finish_reason "length"). */
  truncatedCalls: number;
  /** Sum of each answer's wait to its first words, over `firstTokenAnswers`. */
  firstTokenMs: number;
  /** Answers that measured a first token — the denominator for `firstTokenMs`. */
  firstTokenAnswers: number;
};

const toCount = (value: unknown): number =>
  Number.isFinite(value) ? Math.max(0, Math.round(Number(value))) : 0;

const toOptionalCount = (value: unknown): number | null =>
  Number.isFinite(value) ? Math.max(0, Math.round(Number(value))) : null;

const toText = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;

const toUsageRecord = (raw: unknown): Record<string, unknown> =>
  raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};

const toUsageList = (raw: unknown): Record<string, unknown>[] =>
  Array.isArray(raw) ? raw.map(toUsageRecord) : [];

const toUsageWindow = (raw: unknown): UsageWindow => {
  const record = toUsageRecord(raw);
  return {
    inputTokens: toCount(record.inputTokens),
    outputTokens: toCount(record.outputTokens),
    totalTokens: toCount(record.totalTokens),
    aiMessages: toCount(record.aiMessages),
    cachedInputTokens: toCount(record.cachedInputTokens),
    reasoningTokens: toCount(record.reasoningTokens),
    modelMs: toCount(record.modelMs),
    modelCalls: toCount(record.modelCalls),
    toolCalls: toCount(record.toolCalls),
    detailedAnswers: toCount(record.detailedAnswers),
    detailedInputTokens: toCount(record.detailedInputTokens),
    costMicros: toCount(record.costMicros),
    unpricedCalls: toCount(record.unpricedCalls),
    truncatedCalls: toCount(record.truncatedCalls),
    firstTokenMs: toCount(record.firstTokenMs),
    firstTokenAnswers: toCount(record.firstTokenAnswers),
  };
};

// Per model and per agent × model (plan 41): cost, cut-off calls, and speed.
// `ttftCalls` and `genMs` are the denominators for the averages — only calls
// that streamed report them, so older calls never drag a speed down.
const toUsageCallMetrics = (record: Record<string, unknown>) => ({
  costMicros: toCount(record.costMicros),
  unpricedCalls: toCount(record.unpricedCalls),
  truncatedCalls: toCount(record.truncatedCalls),
  ttftMs: toCount(record.ttftMs),
  ttftCalls: toCount(record.ttftCalls),
  genMs: toCount(record.genMs),
  genOutputTokens: toCount(record.genOutputTokens),
});

// One tool's settled calls (plan 41). Metrics only — never arguments or output.
// A row without a name cannot be keyed or labelled, so it is dropped.
const toUsageToolBreakdown = (record: Record<string, unknown>) => ({
  toolName: toText(record.toolName) ?? "",
  calls: toCount(record.calls),
  errors: toCount(record.errors),
  durationMs: toCount(record.durationMs),
  outputChars: toCount(record.outputChars),
});
export type UsageToolBreakdown = ReturnType<typeof toUsageToolBreakdown>;

const toUsageTools = (raw: unknown): UsageToolBreakdown[] =>
  toUsageList(raw)
    .map(toUsageToolBreakdown)
    .filter((tool) => tool.toolName);

const toUsageSummary = (raw: Record<string, unknown>) => ({
  totals: toUsageWindow(raw.totals),
  conversations: toCount(raw.conversations),
  today: toUsageWindow(raw.today),
  last7Days: toUsageWindow(raw.last7Days),
  previous7Days: toUsageWindow(raw.previous7Days),
  last30Days: toUsageWindow(raw.last30Days),
  perAgent: toUsageList(raw.perAgent).map((record) => ({
    ...toUsageWindow(record),
    agentName: toText(record.agentName) ?? "Unknown agent",
  })),
  perModel: toUsageList(raw.perModel).map((record) => ({
    model: toText(record.model) ?? "Model not recorded",
    calls: toCount(record.calls),
    inputTokens: toCount(record.inputTokens),
    cachedInputTokens: toCount(record.cachedInputTokens),
    outputTokens: toCount(record.outputTokens),
    modelMs: toCount(record.modelMs),
    ...toUsageCallMetrics(record),
  })),
  daily: toUsageList(raw.daily).map((record) => ({
    ...toUsageWindow(record),
    date: typeof record.date === "string" ? record.date : "",
  })),
  perTool: toUsageTools(raw.perTool),
  agentCount: toCount(raw.agentCount),
  nearCompactionCount: toCount(raw.nearCompactionCount),
});

export const UsageSummarySchema = z.record(z.string(), z.unknown()).transform(toUsageSummary);
export type UsageSummary = z.infer<typeof UsageSummarySchema>;
export type UsageDailyPoint = UsageSummary["daily"][number];

const toUsageConversationRow = (record: Record<string, unknown>) => ({
  id: toText(record.id) ?? "",
  title: toText(record.title),
  agentId: toText(record.agentId),
  agentName: toText(record.agentName),
  agentIcon: toText(record.agentIcon),
  isArchived: record.isArchived === true,
  answers: toCount(record.answers),
  inputTokens: toCount(record.inputTokens),
  cachedInputTokens: toCount(record.cachedInputTokens),
  outputTokens: toCount(record.outputTokens),
  totalTokens: toCount(record.totalTokens),
  modelCalls: toCount(record.modelCalls),
  toolCalls: toCount(record.toolCalls),
  modelMs: toCount(record.modelMs),
  contextTokens: toOptionalCount(record.contextTokens),
  contextWindow: toOptionalCount(record.contextWindow),
  updatedAt: toText(record.updatedAt),
  costMicros: toCount(record.costMicros),
  truncatedCalls: toCount(record.truncatedCalls),
});

export const UsageConversationPageSchema = z.record(z.string(), z.unknown()).transform((raw) => {
  const priv = raw.private ? toUsageRecord(raw.private) : null;
  return {
    items: toUsageList(raw.items).map(toUsageConversationRow).filter((row) => row.id),
    nextCursor: toText(raw.nextCursor),
    private: priv
      ? {
          conversations: toCount(priv.conversations),
          answers: toCount(priv.answers),
          totalTokens: toCount(priv.totalTokens),
        }
      : null,
  };
});
export type UsageConversationPage = z.infer<typeof UsageConversationPageSchema>;
export type UsageConversationRow = UsageConversationPage["items"][number];

const toUsageAgentGroup = (record: Record<string, unknown>) => ({
  // "compaction": the summary calls that compacted a conversation (plan 34).
  scope:
    record.scope === "subagent" || record.scope === "compaction"
      ? (record.scope as "subagent" | "compaction")
      : ("main" as const),
  agentId: toText(record.agentId),
  agentName: toText(record.agentName) ?? "Agent",
  model: toText(record.model),
  calls: toCount(record.calls),
  inputTokens: toCount(record.inputTokens),
  cachedInputTokens: toCount(record.cachedInputTokens),
  outputTokens: toCount(record.outputTokens),
  reasoningTokens: toCount(record.reasoningTokens),
  modelMs: toCount(record.modelMs),
  ...toUsageCallMetrics(record),
});
export type UsageAgentGroup = ReturnType<typeof toUsageAgentGroup>;

export const UsageConversationDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  id: toText(raw.id) ?? "",
  title: toText(raw.title),
  isArchived: raw.isArchived === true,
  answers: toCount(raw.answers),
  replaced: toCount(raw.replaced),
  inputTokens: toCount(raw.inputTokens),
  cachedInputTokens: toCount(raw.cachedInputTokens),
  outputTokens: toCount(raw.outputTokens),
  totalTokens: toCount(raw.totalTokens),
  modelCalls: toCount(raw.modelCalls),
  toolCalls: toCount(raw.toolCalls),
  modelMs: toCount(raw.modelMs),
  detailedAnswers: toCount(raw.detailedAnswers),
  detailedInputTokens: toCount(raw.detailedInputTokens),
  callsComplete: raw.callsComplete !== false,
  costMicros: toCount(raw.costMicros),
  unpricedCalls: toCount(raw.unpricedCalls),
  truncatedCalls: toCount(raw.truncatedCalls),
  groups: toUsageList(raw.groups).map(toUsageAgentGroup),
  tools: toUsageTools(raw.tools),
  branch: toUsageList(raw.branch).map((record) => ({
    id: toText(record.id) ?? "",
    createdAt: toText(record.createdAt),
    agentName: toText(record.agentName),
    model: toText(record.model),
    inputTokens: toCount(record.inputTokens),
    outputTokens: toCount(record.outputTokens),
    cachedInputTokens: toCount(record.cachedInputTokens),
    modelCalls: toOptionalCount(record.modelCalls),
    toolCalls: toOptionalCount(record.toolCalls),
    modelMs: toOptionalCount(record.modelMs),
    contextTokens: toOptionalCount(record.contextTokens),
    contextWindow: toOptionalCount(record.contextWindow),
    compactionPercent: Number.isFinite(record.compactionPercent) ? Number(record.compactionPercent) : null,
    // Null for an answer from before plan 41 (or one that spent nothing), so
    // the row can leave the figure out instead of claiming "$0.00".
    costMicros: toOptionalCount(record.costMicros),
    unpricedCalls: toOptionalCount(record.unpricedCalls),
    truncatedCalls: toOptionalCount(record.truncatedCalls),
    firstTokenMs: toOptionalCount(record.firstTokenMs),
  })),
  branchTruncated: raw.branchTruncated === true,
}));
type UsageConversationDetail = z.infer<typeof UsageConversationDetailSchema>;
export type UsageAnswerPoint = UsageConversationDetail["branch"][number];

const USAGE_AGENT_KINDS = ["platform", "custom", "deleted"] as const;
export type UsageAgentKind = (typeof USAGE_AGENT_KINDS)[number];

const toUsageAgentEntity = (record: Record<string, unknown>) => ({
  key: toText(record.key) ?? "",
  agentId: toText(record.agentId),
  name: toText(record.name) ?? "Unknown agent",
  icon: toText(record.icon),
  kind: (USAGE_AGENT_KINDS as readonly string[]).includes(String(record.kind))
    ? (record.kind as UsageAgentKind)
    : ("deleted" as UsageAgentKind),
  engine: toText(record.engine),
  version: toText(record.version),
  isActive: record.isActive !== false,
  createdAt: toText(record.createdAt),
  answers: toCount(record.answers),
  conversations: toCount(record.conversations),
  inputTokens: toCount(record.inputTokens),
  cachedInputTokens: toCount(record.cachedInputTokens),
  outputTokens: toCount(record.outputTokens),
  totalTokens: toCount(record.totalTokens),
  modelMs: toCount(record.modelMs),
  modelCalls: toCount(record.modelCalls),
  toolCalls: toCount(record.toolCalls),
  detailedAnswers: toCount(record.detailedAnswers),
  detailedInputTokens: toCount(record.detailedInputTokens),
  costMicros: toCount(record.costMicros),
  truncatedCalls: toCount(record.truncatedCalls),
  lastUsedAt: toText(record.lastUsedAt),
  subagents: (Array.isArray(record.subagents) ? record.subagents : []).filter(
    (name): name is string => typeof name === "string",
  ),
  models: (Array.isArray(record.models) ? record.models : []).filter(
    (name): name is string => typeof name === "string",
  ),
});
export type UsageAgentEntity = ReturnType<typeof toUsageAgentEntity>;

export const UsageAgentListSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  items: toUsageList(raw.items).map(toUsageAgentEntity).filter((agent) => agent.key),
}));

export const UsageAgentDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  agent: toUsageAgentEntity(toUsageRecord(raw.agent)),
  groups: toUsageList(raw.groups).map(toUsageAgentGroup),
  tools: toUsageTools(raw.tools),
  daily: toUsageList(raw.daily).map((record) => ({
    ...toUsageWindow(record),
    date: typeof record.date === "string" ? record.date : "",
  })),
  topConversations: toUsageList(raw.topConversations)
    .map((record) => ({
      id: toText(record.id) ?? "",
      title: toText(record.title),
      totalTokens: toCount(record.totalTokens),
      answers: toCount(record.answers),
    }))
    .filter((conversation) => conversation.id),
}));

// One account this browser is signed in to. The backend never sends a token —
// the parked credential stays server-side — so there is nothing sensitive here.
// `current` marks the active account; `expired` a parked session whose refresh
// token aged out (still listed, because vanishing silently reads as a bug).
const AccountSummarySchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  id: typeof raw.id === "string" ? raw.id : "",
  username: typeof raw.username === "string" ? raw.username : "",
  email: typeof raw.email === "string" ? raw.email : undefined,
  displayName: typeof raw.displayName === "string" ? raw.displayName : undefined,
  // The user's own photo wins over a provider URL.
  avatarUrl:
    avatarPathFor(typeof raw.id === "string" ? raw.id : "", raw.avatarUpdatedAt) ??
    (typeof raw.avatarUrl === "string" ? raw.avatarUrl : undefined),
  isActive: typeof raw.isActive === "boolean" ? raw.isActive : true,
  current: raw.current === true,
  expired: raw.expired === true,
}));
export type AccountSummary = z.infer<typeof AccountSummarySchema>;

export const AccountListSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  accounts: Array.isArray(raw.accounts)
    ? raw.accounts.map((row) => AccountSummarySchema.parse(row))
    : [],
  // Fail closed on a malformed answer: better to hide "add account" than to
  // offer an action the server will reject.
  canAddAccount: raw.canAddAccount === true,
  maxAccounts: typeof raw.maxAccounts === "number" ? raw.maxAccounts : 0,
}));
export type AccountList = z.infer<typeof AccountListSchema>;

// ---------------------------------------------------------------------------
// Sign-in providers and linked sign-in methods
// ---------------------------------------------------------------------------
// The bridge can run several identity providers at once (Microsoft Entra and
// any OpenID Connect IdP), and an account may link extra sign-in methods to
// itself while signed in — never merged by email. `kind` only picks the look:
// "entra" wears Microsoft's mark, everything else a neutral one, so an unknown
// kind reads as null and is never shown as Microsoft.
const signInKind = (value: unknown): "entra" | "oidc" | null =>
  value === "entra" || value === "oidc" ? value : null;

// `brand` picks the provider's own button and mark (`shared/ui/idp-logo`);
// anything not on the list reads as null, the neutral key.
const SIGN_IN_BRANDS = [
  "microsoft",
  "keycloak",
  "authentik",
  "zitadel",
  "authelia",
  "google",
  "aws",
  "oracle",
] as const;
const signInBrand = (value: unknown): (typeof SIGN_IN_BRANDS)[number] | null =>
  (SIGN_IN_BRANDS as readonly unknown[]).includes(value) ? (value as (typeof SIGN_IN_BRANDS)[number]) : null;

const SignInProviderSchema = z.record(z.string(), z.unknown()).transform((raw) => {
  const id = typeof raw.id === "string" ? raw.id : "";
  return {
    id,
    label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : id,
    kind: signInKind(raw.kind),
    brand: signInBrand(raw.brand),
  };
});
type SignInProvider = z.infer<typeof SignInProviderSchema>;

// A list of providers; a malformed entry, or one without an id (nothing to
// send the bridge), is skipped rather than failing the whole answer.
const signInProviderList = (value: unknown): SignInProvider[] =>
  Array.isArray(value)
    ? value.flatMap((row) => {
        const parsed = SignInProviderSchema.safeParse(row);
        return parsed.success && parsed.data.id ? [parsed.data] : [];
      })
    : [];

// GET /auth/config (public). `providers` is in display order; an older bridge
// sends none and names only its one `identityProvider`.
export const AuthConfigSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  providers: signInProviderList(raw.providers),
  identityProvider: typeof raw.identityProvider === "string" ? raw.identityProvider : null,
}));
export type AuthConfig = z.infer<typeof AuthConfigSchema>;

// GET /auth/oidc/choice (public): the account that is open at the provider, for
// "this one, or another?". Without a name the provider would not say who it is.
export const AccountChoiceSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  label: typeof raw.label === "string" ? raw.label : "",
  brand: signInBrand(raw.brand),
  name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim() : null,
  email: typeof raw.email === "string" && raw.email ? raw.email : null,
  // False when the sign-in began in the mobile app or in Settings: closing the
  // question must then lead back there, so anything unclear reads as false.
  startedHere: raw.startedHere === true,
}));
export type AccountChoice = z.infer<typeof AccountChoiceSchema>;

const SignInMethodSchema = z.record(z.string(), z.unknown()).transform((raw) => {
  const provider = typeof raw.provider === "string" ? raw.provider : "";
  return {
    // Null for the primary method: it is the account's own identity, not a link.
    id: typeof raw.id === "string" && raw.id ? raw.id : null,
    provider,
    label: typeof raw.label === "string" && raw.label.trim() ? raw.label.trim() : provider,
    kind: signInKind(raw.kind),
    brand: signInBrand(raw.brand),
    email: typeof raw.email === "string" && raw.email ? raw.email : null,
    primary: raw.primary === true,
    // `isoOrNull` (Delete account, below) drops a date that does not parse, so
    // a formatter never gets an invalid one (Intl throws a RangeError on it).
    createdAt: isoOrNull(raw.createdAt),
    lastUsedAt: isoOrNull(raw.lastUsedAt),
  };
});
export type SignInMethod = z.infer<typeof SignInMethodSchema>;

// GET /auth/identities. Fails closed: a missing `maxLinked` reads as 0, which
// disables Link rather than offering an action the server would refuse.
export const SignInMethodsSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  methods: Array.isArray(raw.methods)
    ? raw.methods.flatMap((row) => {
        const parsed = SignInMethodSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      })
    : [],
  linkable: signInProviderList(raw.linkable),
  maxLinked: typeof raw.maxLinked === "number" && raw.maxLinked > 0 ? raw.maxLinked : 0,
}));
export type SignInMethods = z.infer<typeof SignInMethodsSchema>;

// POST /auth/identities/link: where the browser goes to prove the new method.
export const SignInLinkStartSchema = z.object({ url: z.string().min(1) });

// One place the account is signed in: a browser, or the phone app. The names
// come from what the device said about itself, so any of them may be missing.
const DeviceSessionSchema = z
  .object({ id: z.string().min(1) })
  .passthrough()
  .transform((raw) => {
    const name = (value: unknown) => (typeof value === "string" && value.trim() ? value.trim() : null);
    return {
      id: raw.id,
      kind: raw.kind === "app" ? ("app" as const) : ("web" as const),
      device: name(raw.device),
      system: name(raw.system),
      browser: name(raw.browser),
      current: raw.current === true,
      createdAt: isoOrNull(raw.createdAt),
      lastSeenAt: isoOrNull(raw.lastSeenAt),
    };
  });
export type DeviceSession = z.infer<typeof DeviceSessionSchema>;

// GET /auth/sessions, in the bridge's order (this one first, then the most
// recently active). A row without an id is skipped: it could not be signed out.
export const DeviceSessionsSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  sessions: Array.isArray(raw.sessions)
    ? raw.sessions.flatMap((row) => {
        const parsed = DeviceSessionSchema.safeParse(row);
        return parsed.success ? [parsed.data] : [];
      })
    : [],
}));
export type DeviceSessions = z.infer<typeof DeviceSessionsSchema>;

// GET/PUT /notifications/{user}: what the phones are told, and which phones are.
// "questions": what waits for the person, in a chat, a schedule or a workflow.
// "agents": what an agent tells them itself while it works.
export const NotificationSettingsSchema = z.object({
  available: z.boolean(),
  answers: z.boolean(),
  questions: z.boolean(),
  schedules: z.boolean(),
  workflows: z.boolean(),
  agents: z.boolean(),
  phones: z
    .array(z.object({ device: z.string().nullable().catch(null), system: z.string().nullable().catch(null) }))
    .catch([]),
});
export type NotificationSettings = z.infer<typeof NotificationSettingsSchema>;
export type NotificationChoices = Omit<NotificationSettings, "available" | "phones">;

// ---------------------------------------------------------------------------
// Tool-result image blocks
// ---------------------------------------------------------------------------
// A tool that returns an image (`read_file` on a PNG) hands back content blocks.
// The agents service replaces the original base64 with a bounded thumbnail
// before emitting — the model still gets the full image — so what arrives here
// is `preview_base64` plus the original size, or `omitted` when it could not be
// shrunk. The raw `base64` key never reaches the client.
const ToolResultImageSchema = z.object({
  type: z.literal("image"),
  mime_type: z.string().catch("image/png"),
  preview_base64: z.string().optional(),
  bytes: z.number().optional(),
  omitted: z.boolean().catch(false),
});
export type ToolResultImage = z.infer<typeof ToolResultImageSchema>;

/**
 * Pull image blocks out of a tool result, if it is one.
 *
 * Returns an empty array for every other shape, so the caller can fall back to
 * rendering the payload as JSON. Parsing is best-effort by design: a tool
 * result is semi-trusted content and a malformed one must not throw inside a
 * message render.
 */
export const parseToolResultImages = (output: unknown): ToolResultImage[] => {
  let blocks: unknown = output;
  if (typeof output === "string") {
    if (!output.includes('"image"')) return [];
    try {
      blocks = JSON.parse(output);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(blocks)) return [];
  return blocks.flatMap((block) => {
    const parsed = ToolResultImageSchema.safeParse(block);
    return parsed.success ? [parsed.data] : [];
  });
};

// ---------------------------------------------------------------------------
// Export my data (plan 27)
// ---------------------------------------------------------------------------
// Whether exports are on, and when this user may start the next one.
// `availableAt` is an ISO instant while the cooldown runs, null otherwise.
// The cooldown falls back to the server's default window, one week.
export const ExportStatusSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  enabled: raw.enabled === true,
  availableAt: typeof raw.availableAt === "string" && raw.availableAt ? raw.availableAt : null,
  cooldownMinutes:
    typeof raw.cooldownMinutes === "number" && raw.cooldownMinutes > 0 ? raw.cooldownMinutes : 7 * 24 * 60,
}));
export type ExportStatus = z.infer<typeof ExportStatusSchema>;

// A one-time download token. Only the URL-safe alphabet is accepted, since the
// token is placed into a download URL.
export const ExportTokenSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  token: typeof raw.token === "string" && /^[A-Za-z0-9_-]+$/.test(raw.token) ? raw.token : "",
  expiresInSeconds: typeof raw.expiresInSeconds === "number" ? raw.expiresInSeconds : 0,
}));
export type ExportToken = z.infer<typeof ExportTokenSchema>;

// ---------------------------------------------------------------------------
// Delete account (plan 32)
// ---------------------------------------------------------------------------
const isoOrNull = (value: unknown): string | null =>
  typeof value === "string" && value && !Number.isNaN(Date.parse(value)) ? value : null;

// The answer to a bug that was reported (docs/flows/problem-reports.md).
export const ProblemReportCreatedSchema = z.object({ id: z.string() });

// An account scheduled for deletion, as `/auth/session` reports it. Null unless
// both dates are present and valid — a half-formed value must never put the
// user on the pending-deletion screen.
export const PendingDeletionSchema = z.unknown().transform((raw) => {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const requestedAt = isoOrNull(record.requestedAt);
  const scheduledFor = isoOrNull(record.scheduledFor);
  if (!requestedAt || !scheduledFor) return null;
  return { requestedAt, scheduledFor, inProgress: record.inProgress === true };
});
export type PendingDeletion = NonNullable<z.infer<typeof PendingDeletionSchema>>;

// Everything the Delete account card and the pending screen need. Fails safe:
// a missing flag reads as "re-authentication required" and "not enabled".
export const AccountDeletionStatusSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  enabled: raw.enabled === true,
  pending: raw.pending === true,
  requestedAt: isoOrNull(raw.requestedAt),
  scheduledFor: isoOrNull(raw.scheduledFor),
  inProgress: raw.inProgress === true,
  graceDays: typeof raw.graceDays === "number" && raw.graceDays > 0 ? raw.graceDays : 14,
  reauthRequired: raw.reauthRequired !== false,
  confirmWith: typeof raw.confirmWith === "string" ? raw.confirmWith : "",
}));
export type AccountDeletionStatus = z.infer<typeof AccountDeletionStatusSchema>;

// One slash command in the composer's "/" menu (plan 35). Fails safe: a row
// without a usable name or kind is dropped, and anything unclear reads as
// unavailable — the server refuses an unavailable command anyway.
const SlashCommandSchema = z.record(z.string(), z.unknown()).transform((raw) => {
  const name = typeof raw.name === "string" && /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(raw.name) ? raw.name : null;
  // `agent` (plan 50 R10): the turn is answered by another agent (`/research` → Deep research).
  const kind = raw.kind === "action" || raw.kind === "prompt" || raw.kind === "agent" ? raw.kind : null;
  if (!name || !kind) return null;
  return {
    name,
    kind,
    description: typeof raw.description === "string" ? raw.description : "",
    argumentHint: typeof raw.argumentHint === "string" ? raw.argumentHint : "",
    readOnly: raw.readOnly === true,
    source: typeof raw.source === "string" ? raw.source : "builtin",
    available: raw.available === true,
    unavailableReason: typeof raw.unavailableReason === "string" ? raw.unavailableReason : null,
    // What the reason is about, as a code the UI words itself (`web_search`: no web search server, plan 06).
    unavailableCode: typeof raw.unavailableCode === "string" ? raw.unavailableCode : null,
    // An agent command's limits (plan 06): starts per hour, and how long a run may wait on the user.
    runsPerHour: typeof raw.runsPerHour === "number" && raw.runsPerHour > 0 ? raw.runsPerHour : null,
    pauseSeconds: typeof raw.pauseSeconds === "number" && raw.pauseSeconds > 0 ? raw.pauseSeconds : null,
    // `kind: "agent"` only: the slug of the agent that answers, and its name for the menu.
    agent: typeof raw.agent === "string" ? raw.agent : null,
    agentName: typeof raw.agentName === "string" && raw.agentName.trim() ? raw.agentName.trim() : null,
  };
});
export type SlashCommand = NonNullable<z.infer<typeof SlashCommandSchema>>;

export const SlashCommandListSchema = z
  .record(z.string(), z.unknown())
  .transform((raw) =>
    (Array.isArray(raw.commands) ? raw.commands : [])
      .map((row) => SlashCommandSchema.safeParse(row))
      .flatMap((parsed) => (parsed.success && parsed.data ? [parsed.data] : [])),
  )
  .catch([]);

// ---------------------------------------------------------------------------
// Workflows (plan 38): definitions, the node catalogue, runs and their events.
//
// The bridge already camelCases every field; these mappers default each one so
// a field-level mismatch degrades instead of rejecting the response, and they
// keep the hand-written view types in `types/workflows.ts` honest — the API
// module annotates its return types with those, so a mapper that drifts from
// them fails the typecheck. `.transform` (not per-field `.catch`) on purpose:
// it keeps every output key required.
// ---------------------------------------------------------------------------
const WORKFLOW_RUN_STATUSES = ["queued", "running", "waiting", "succeeded", "failed", "cancelled"] as const;
const WORKFLOW_FIELD_TYPES = ["string", "number", "boolean", "object", "array"] as const;

const wfRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const wfRecords = (value: unknown): Record<string, unknown>[] =>
  Array.isArray(value) ? value.filter((row) => row && typeof row === "object" && !Array.isArray(row)).map(wfRecord) : [];
const wfString = (value: unknown, fallback = ""): string => (typeof value === "string" ? value : fallback);
const wfNullableString = (value: unknown): string | null =>
  typeof value === "string" && value ? value : null;
const wfNullableInt = (value: unknown): number | null =>
  typeof value === "number" && Number.isInteger(value) ? value : null;
const wfOneOf = <T extends string>(options: readonly T[], value: unknown, fallback: T): T =>
  options.includes(value as T) ? (value as T) : fallback;
const wfFieldType = (value: unknown) => wfOneOf(WORKFLOW_FIELD_TYPES, value, "string");

const toWorkflowSpec = (raw: unknown) => {
  const spec = wfRecord(raw);
  return {
    version: 1 as const,
    name: wfString(spec.name),
    ...(typeof spec.description === "string" ? { description: spec.description } : {}),
    inputs: wfRecords(spec.inputs).map((input) => ({
      name: wfString(input.name),
      type: wfFieldType(input.type),
      ...(typeof input.required === "boolean" ? { required: input.required } : {}),
      ...("default" in input ? { default: input.default } : {}),
      ...(typeof input.description === "string" ? { description: input.description } : {}),
    })),
    // No `state` (variables are the names Set steps write) and no node `assign`:
    // a spec stored before that still reads, without them.
    nodes: wfRecords(spec.nodes).map((node) => {
      const position = wfRecord(node.position);
      const { assign: _assign, ...rawConfig } = wfRecord(node.config);
      // Plan 50 R6: run settings, defaulted; a legacy `config.timeout_seconds` moves into them.
      const settings = readStepSettings(node.settings, rawConfig);
      const { timeout_seconds: _timeout, ...config } = rawConfig;
      return {
        id: wfString(node.id),
        kind: wfString(node.kind),
        label: wfNullableString(node.label),
        config,
        position: {
          x: typeof position.x === "number" ? position.x : 0,
          y: typeof position.y === "number" ? position.y : 0,
        },
        settings,
      };
    }),
    edges: wfRecords(spec.edges).map((edge) => ({
      id: wfString(edge.id),
      source: wfString(edge.source),
      target: wfString(edge.target),
      branch: wfNullableString(edge.branch),
    })),
    // Sticky notes and the orientation (plan 50 R3); a spec saved before them has none / left → right.
    notes: wfRecords(spec.notes)
      .map((note) => {
        const position = wfRecord(note.position);
        return {
          id: wfString(note.id),
          text: wfString(note.text),
          position: {
            x: typeof position.x === "number" ? position.x : 0,
            y: typeof position.y === "number" ? position.y : 0,
          },
          width: typeof note.width === "number" ? note.width : null,
        };
      })
      .filter((note) => note.id),
    layout: { direction: wfRecord(spec.layout).direction === "TB" ? ("TB" as const) : ("LR" as const) },
  };
};

const WORKFLOW_SCHEDULE_STATUSES = ["active", "paused", "finished"] as const;
const WORKFLOW_SCHEDULE_MISSED = ["once", "skip"] as const;

// A workflow's schedule, from its `trigger.schedule` start node — absent (or
// null) for a workflow that is only started by hand. Read leniently: an older
// bridge sends no `schedule` at all.
const readWorkflowSchedule = (schedule: Record<string, unknown>) => ({
  status: wfOneOf(WORKFLOW_SCHEDULE_STATUSES, schedule.status, "active"),
  kind: wfString(schedule.kind),
  spec: wfRecord(schedule.spec),
  timezone: wfNullableString(schedule.timezone),
  nextRunAt: wfNullableString(schedule.nextRunAt),
  lastRunAt: wfNullableString(schedule.lastRunAt),
  lastRunStatus: wfNullableString(schedule.lastRunStatus),
  // Plan 50 R9: what a missed slot does; an older bridge sends none (one catch-up run).
  missed: wfOneOf(WORKFLOW_SCHEDULE_MISSED, schedule.missed, "once"),
});
const toWorkflowSchedule = (raw: unknown) =>
  raw && typeof raw === "object" && !Array.isArray(raw) ? readWorkflowSchedule(wfRecord(raw)) : null;
/** `POST …/schedule/pause|resume`: the schedule as it now stands (`WorkflowScheduleOut`). */
export const WorkflowScheduleSchema = z.record(z.string(), z.unknown()).transform(readWorkflowSchedule);

// A workflow's newest run of any trigger (`WorkflowOut.lastRun`): null when it
// never ran, or when what came is not a run (no id). An unknown status reads as
// `failed`, as a run's does (`toWorkflowRun`).
const toWorkflowLastRun = (raw: unknown) => {
  const run = wfRecord(raw);
  const id = wfString(run.id);
  if (!id) return null;
  return {
    id,
    status: wfOneOf(WORKFLOW_RUN_STATUSES, run.status, "failed"),
    startedAt: wfString(run.startedAt),
    finishedAt: wfNullableString(run.finishedAt),
    trigger: wfString(run.trigger, "manual"),
  };
};

const WORKFLOW_ORIGINS = ["user", "template", "agent"] as const;
const WORKFLOW_ROW_STATUSES = ["draft", "active", "archived"] as const;
const WORKFLOW_NOTIFY_MODES = ["never", "needs_me", "every_run"] as const;
const isSpecObject = (value: unknown) => Boolean(value) && typeof value === "object" && !Array.isArray(value);
/** "Notify me" (`WorkflowNotify`): unknown values read as never / no email. */
const toWorkflowNotify = (raw: unknown) => {
  const notify = wfRecord(raw);
  return { mode: wfOneOf(WORKFLOW_NOTIFY_MODES, notify.mode, "never"), email: notify.email === true };
};
export const WorkflowNotifySchema = z.unknown().transform(toWorkflowNotify);

const toWorkflow = (raw: Record<string, unknown>) => ({
  id: wfString(raw.id),
  name: wfString(raw.name, "Untitled workflow"),
  description: wfNullableString(raw.description),
  // Plan 50 R5: `spec` is the live one (null before the first Publish), `draft` the autosaved one.
  spec: isSpecObject(raw.spec) ? toWorkflowSpec(raw.spec) : null,
  draft: isSpecObject(raw.draft) ? toWorkflowSpec(raw.draft) : null,
  draftRev: wfNullableInt(raw.draftRev) ?? 0,
  latestVersionNo: wfNullableInt(raw.latestVersionNo),
  // An older bridge sends no `liveVersionNo`: then the newest version is live (today's behaviour).
  liveVersionNo: "liveVersionNo" in raw ? wfNullableInt(raw.liveVersionNo) : wfNullableInt(raw.latestVersionNo),
  unpublishedChanges: typeof raw.unpublishedChanges === "boolean" ? raw.unpublishedChanges : null,
  origin: wfOneOf(WORKFLOW_ORIGINS, raw.origin, "user"),
  // Plan 50 R10: an agent's draft stays `draft` (out of every list) until Saved.
  status: wfOneOf(WORKFLOW_ROW_STATUSES, raw.status, "active"),
  sourceConversationId: wfNullableString(raw.sourceConversationId ?? raw.source_conversation_id),
  notify: toWorkflowNotify(raw.notify),
  createdAt: wfNullableString(raw.createdAt),
  updatedAt: wfNullableString(raw.updatedAt),
  // Only when the bridge sends one, so a summary without it reads as before.
  ...("schedule" in raw ? { schedule: toWorkflowSchedule(raw.schedule) } : {}),
  // Likewise: an older bridge sends no `lastRun`, and the row then falls back
  // to the schedule's last fire.
  ...("lastRun" in raw ? { lastRun: toWorkflowLastRun(raw.lastRun) } : {}),
});
export const WorkflowSchema = z.record(z.string(), z.unknown()).transform(toWorkflow);
export const WorkflowListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((rows) => wfRecords(rows).map(toWorkflow).filter((workflow) => workflow.id));

// A workflow's history (kept versions). Every field is read here, or the
// panel never sees it: a new one must be added to these mappers.
const wfInt = (value: unknown, fallback = 0): number =>
  typeof value === "number" && Number.isInteger(value) ? value : fallback;
const toWorkflowVersionSummary = (raw: Record<string, unknown>) => ({
  versionNo: wfInt(raw.versionNo),
  createdAt: wfNullableString(raw.createdAt),
  createdBy: wfString(raw.createdBy),
  restoredFrom: wfNullableInt(raw.restoredFrom),
  name: wfString(raw.name),
  description: wfString(raw.description),
  nodeCount: wfInt(raw.nodeCount),
  edgeCount: wfInt(raw.edgeCount),
});
/** `GET …/versions`: newest first; rows without a usable number are dropped. */
export const WorkflowVersionPageSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  items: wfRecords(raw.items)
    .map(toWorkflowVersionSummary)
    .filter((version) => version.versionNo > 0),
  nextBefore: wfNullableInt(raw.nextBefore),
}));
/** `GET …/versions/{n}`: one version with its spec. */
export const WorkflowVersionDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  versionNo: wfInt(raw.versionNo),
  createdAt: wfNullableString(raw.createdAt),
  createdBy: wfString(raw.createdBy),
  restoredFrom: wfNullableInt(raw.restoredFrom),
  spec: toWorkflowSpec(raw.spec),
}));

const toWorkflowNodeKind = (raw: Record<string, unknown>) => ({
  kind: wfString(raw.kind),
  label: wfString(raw.label, wfString(raw.kind)),
  group: wfString(raw.group, "other"),
  description: wfString(raw.description),
  branches: Array.isArray(raw.branches) ? raw.branches.filter((b): b is string => typeof b === "string") : [],
  dynamicBranches: raw.dynamicBranches === true,
  isTrigger: raw.isTrigger === true,
  configSchema: wfRecord(raw.configSchema),
  // Absent on an older catalogue: every kind it lists is runnable.
  available: raw.available !== false,
  unavailableReason: raw.available === false ? wfNullableString(raw.unavailableReason) : null,
  // Plan 50 R6: the run settings the kind takes; an older catalogue offers none.
  settings: readSettingsSupport(raw.settings),
  errorBranch: wfString(raw.errorBranch, ERROR_BRANCH) || ERROR_BRANCH,
  // Plan 50 R7: whether its output can be pinned; an older catalogue sends none (read from the kind).
  ...(typeof raw.pinnable === "boolean" ? { pinnable: raw.pinnable } : {}),
});
// The catalogue is passed through from the engine: a bare list of kinds, or an
// object holding it under `kinds` / `nodes` — either is accepted.
export const WorkflowCatalogSchema = z
  .unknown()
  .transform((raw) => {
    const rows = Array.isArray(raw) ? raw : wfRecord(raw).kinds ?? wfRecord(raw).nodes;
    return wfRecords(rows).map(toWorkflowNodeKind).filter((kind) => kind.kind);
  });

// `GET /v1/workflows/tools`: the tools a tool step may call — the native ones
// and (plan 50 R9) the caller's own MCP servers' tools, with each server's
// outcome. A tool's `inputSchema` is the MCP server's own JSON Schema: kept as
// a record and read defensively where it is used (`lib/builder/toolArgs`); an
// MCP description is the server's own, untrusted text (shown as plain text
// only); rows without a name are dropped.
const WORKFLOW_TOOL_SOURCES = ["native", "mcp"] as const;
const WORKFLOW_TOOL_CATEGORIES = ["read", "change", "destructive"] as const;
const toWorkflowTool = (raw: Record<string, unknown>) => ({
  source: wfOneOf(WORKFLOW_TOOL_SOURCES, raw.source, "mcp"),
  name: wfString(raw.name),
  shortName: wfNullableString(raw.shortName),
  server: wfNullableString(raw.server),
  description: wfString(raw.description),
  inputSchema: wfRecord(raw.inputSchema),
  category: WORKFLOW_TOOL_CATEGORIES.includes(raw.category as (typeof WORKFLOW_TOOL_CATEGORIES)[number])
    ? (raw.category as (typeof WORKFLOW_TOOL_CATEGORIES)[number])
    : null,
});
export const WorkflowToolCatalogSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  mcpAvailable: raw.mcpAvailable !== false,
  tools: wfRecords(raw.tools)
    .map(toWorkflowTool)
    .filter((tool) => tool.name),
  // An older bridge sends no `servers`.
  servers: wfRecords(raw.servers)
    .map((server) => ({ id: wfString(server.id), status: wfString(server.status, "ok") }))
    .filter((server) => server.id),
}));

const WORKFLOW_RUN_MODES = ["live", "test"] as const;
const toWorkflowRun = (raw: Record<string, unknown>) => ({
  id: wfString(raw.id),
  workflowId: wfString(raw.workflowId),
  workflowName: wfString(raw.workflowName),
  versionNo: wfNullableInt(raw.versionNo),
  // Plan 50 R7: a test run of the draft; an older bridge sends no mode (every run was live).
  mode: wfOneOf(WORKFLOW_RUN_MODES, raw.mode, "live"),
  testSnapshotId: wfNullableString(raw.testSnapshotId),
  startAt: wfNullableString(raw.startAt),
  stopAt: wfNullableString(raw.stopAt),
  forkedFromRunId: wfNullableString(raw.forkedFromRunId),
  triggerKind: wfString(raw.triggerKind, "manual"),
  status: wfOneOf(WORKFLOW_RUN_STATUSES, raw.status, "failed"),
  error: wfNullableString(raw.error),
  eventCount: typeof raw.eventCount === "number" ? raw.eventCount : 0,
  startedAt: wfString(raw.startedAt),
  finishedAt: wfNullableString(raw.finishedAt),
  createdAt: wfString(raw.createdAt),
  updatedAt: wfString(raw.updatedAt),
});
export const WorkflowRunSchema = z.record(z.string(), z.unknown()).transform(toWorkflowRun);

export const WorkflowRunPageSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  items: wfRecords(raw.items).map(toWorkflowRun).filter((run) => run.id),
  nextCursor: wfNullableString(raw.nextCursor),
}));

/** One persisted run event; null when it has no usable `seq` (dropped by callers). */
const toWorkflowRunEvent = (raw: unknown) => {
  const event = wfRecord(raw);
  if (typeof event.seq !== "number" || !Number.isInteger(event.seq)) return null;
  return {
    seq: event.seq,
    type: wfString(event.type),
    nodeId: wfNullableString(event.nodeId),
    executionId: wfNullableString(event.executionId),
    parentExecutionId: wfNullableString(event.parentExecutionId),
    payload: wfRecord(event.payload),
    createdAt: wfString(event.createdAt),
  };
};
const toWorkflowRunEvents = (value: unknown) =>
  (Array.isArray(value) ? value : []).flatMap((row) => {
    const event = toWorkflowRunEvent(row);
    return event ? [event] : [];
  });

export const WorkflowRunDetailSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  run: toWorkflowRun(wfRecord(raw.run)),
  inputs: wfRecord(raw.inputs),
  events: toWorkflowRunEvents(raw.events),
  hasMoreEvents: raw.hasMoreEvents === true,
}));

export const WorkflowRunStartedSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  runId: wfString(raw.runId),
}));

/** `GET …/test-snapshots/{id}`: the draft a test run ran. */
export const WorkflowTestSnapshotSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  id: wfString(raw.id),
  workflowId: wfString(raw.workflowId),
  spec: toWorkflowSpec(raw.spec),
  specHash: wfString(raw.specHash),
  createdAt: wfNullableString(raw.createdAt),
}));

// A step's pinned output (plan 50 R7). `output` is any JSON (null included)
// and passed through as is; rows without a step id are dropped.
const toWorkflowPin = (raw: Record<string, unknown>) => ({
  nodeId: wfString(raw.nodeId),
  output: "output" in raw ? raw.output : null,
  sourceRunId: wfNullableString(raw.sourceRunId),
  updatedAt: wfNullableString(raw.updatedAt),
});
/** `PUT …/pins/{nodeId}` / `GET …/pins/{nodeId}`. */
export const WorkflowPinSchema = z.record(z.string(), z.unknown()).transform(toWorkflowPin);
/** `GET …/pins`: `{items}`. */
export const WorkflowPinListSchema = z.record(z.string(), z.unknown()).transform((raw) =>
  wfRecords(raw.items)
    .map(toWorkflowPin)
    .filter((pin) => pin.nodeId),
);

/**
 * A spec's issues, from `POST /v1/workflows/validate` or the `detail.errors`
 * of a 422 on create/update. Rows without a message are dropped.
 */
const WORKFLOW_ISSUE_SEVERITIES = ["error", "warning"] as const;
export const toWorkflowValidationIssues = (value: unknown) =>
  wfRecords(value)
    .map((issue) => ({
      nodeId: wfNullableString(issue.nodeId ?? issue.node_id),
      path: wfString(issue.path),
      message: wfString(issue.message),
      // A warning never blocks Publish; anything else is an error.
      severity: wfOneOf(WORKFLOW_ISSUE_SEVERITIES, issue.severity, "error"),
    }))
    .filter((issue) => issue.message);

export const WorkflowValidationSchema = z.record(z.string(), z.unknown()).transform((raw) => {
  const errors = toWorkflowValidationIssues(raw.errors);
  return { ok: raw.ok === true && !errors.some((issue) => issue.severity === "error"), errors };
});

/** `PUT …/draft`: the new revision and the saved draft's strict issues. */
export const WorkflowDraftSavedSchema = z.record(z.string(), z.unknown()).transform((raw) => ({
  draftRev: wfNullableInt(raw.draftRev) ?? 0,
  updatedAt: wfNullableString(raw.updatedAt),
  issues: toWorkflowValidationIssues(raw.issues),
}));

/** One `data:` frame of the run event stream; null for anything unrecognised. */
export const toWorkflowRunStreamFrame = (raw: unknown) => {
  const frame = wfRecord(raw);
  if (frame.type === "status") {
    const run = toWorkflowRun(wfRecord(frame.run));
    return run.id ? { type: "status" as const, run } : null;
  }
  if (frame.type === "event") {
    const event = toWorkflowRunEvent(frame.event);
    return event ? { type: "event" as const, event } : null;
  }
  return null;
};

// ---------------------------------------------------------------------------
// Async sub-agent tasks (plan 41 §14) — every sub-agent runs as a background
// task with its own lifecycle, outliving the run that started it. The bridge
// sends these over REST (`GET …/tasks`, cancel, resume) and over two sockets:
// the conversation channel (tree changes, every run that starts, the
// composer queue) and one socket per task (that node's live AG-UI events).
// Read leniently and in either casing — the bridge's DTOs mix snake_case and
// camelCase — and `.transform`, so every output key stays required.
// ---------------------------------------------------------------------------
export const ASYNC_TASK_STATUSES = [
  "pending",
  "running",
  "waiting_children",
  "waiting_parent",
  "waiting",
  "success",
  "error",
  "cancelled",
] as const;
export type AsyncTaskStatus = (typeof ASYNC_TASK_STATUSES)[number];
/** The three statuses a task can rest in; anything else is still working. */
export const SETTLED_ASYNC_TASK_STATUSES: readonly AsyncTaskStatus[] = [
  "success",
  "error",
  "cancelled",
];
const ASYNC_TASK_FRAME_EVENTS = ["TASK_STARTED", "TASK_STATUS", "TASK_SETTLED"] as const;
export type AsyncTaskFrameEvent = (typeof ASYNC_TASK_FRAME_EVENTS)[number];

// The first of `keys` the object carries (snake first, camel second).
const atField = (raw: Record<string, unknown>, ...keys: string[]): unknown => {
  for (const key of keys) {
    if (raw[key] !== undefined && raw[key] !== null) return raw[key];
  }
  return undefined;
};
// An ISO timestamp (or epoch ms) as epoch ms; null when absent or unparseable.
const atEpochMs = (value: unknown): number | null => {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "string" || !value) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
};
const atCount = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
// The bridge caps `result_preview` at 2000 characters (§14.1); the UI holds the
// same bound so an over-long body never reaches the DOM whole.
const RESULT_PREVIEW_MAX = 2000;

const toAsyncTask = (raw: Record<string, unknown>) => {
  const usage = wfRecord(raw.usage);
  const preview = wfNullableString(atField(raw, "result_preview", "resultPreview"));
  const depth = atField(raw, "depth");
  return {
    taskId: wfString(atField(raw, "task_id", "taskId")),
    conversationId: wfString(atField(raw, "conversation_id", "conversationId")),
    parentTaskId: wfNullableString(atField(raw, "parent_task_id", "parentTaskId")),
    rootRunId: wfString(atField(raw, "root_run_id", "rootRunId")),
    branchThreadId: wfString(atField(raw, "branch_thread_id", "branchThreadId")),
    spawnedByMessageId: wfNullableString(
      atField(raw, "spawned_by_message_id", "spawnedByMessageId"),
    ),
    depth: typeof depth === "number" && Number.isInteger(depth) && depth > 0 ? depth : 1,
    name: wfString(raw.name, "sub-agent") || "sub-agent",
    subagentPath: wfString(atField(raw, "subagent_path", "subagentPath")),
    description: wfString(raw.description),
    model: wfNullableString(raw.model),
    // An unknown status reads as working, never as settled: a task the UI
    // wrongly believed finished would lose its Stop button.
    status: wfOneOf(ASYNC_TASK_STATUSES, raw.status, "running"),
    resultPreview: preview ? preview.slice(0, RESULT_PREVIEW_MAX) : null,
    error: wfNullableString(raw.error),
    usage: {
      inputTokens: atCount(atField(usage, "input_tokens", "inputTokens")),
      outputTokens: atCount(atField(usage, "output_tokens", "outputTokens")),
    },
    startedAt: atEpochMs(atField(raw, "started_at", "startedAt")),
    settledAt: atEpochMs(atField(raw, "settled_at", "settledAt")),
  };
};
/** One `TaskOut` (cancel / resume answers). */
export const AsyncTaskSchema = z.record(z.string(), z.unknown()).transform(toAsyncTask);
/** `GET …/tasks`: the conversation's tree, flat; rows without an id are dropped. */
export const AsyncTaskListSchema = z
  .array(z.unknown())
  .catch([])
  .transform((rows) =>
    wfRecords(rows)
      .map(toAsyncTask)
      .filter((task) => task.taskId),
  );
export type AsyncTask = z.infer<typeof AsyncTaskSchema>;

/** `GET /tasks/{user}/active-conversations`: the user's conversations whose tasks still work. */
export const TaskBusyConversationsSchema = z
  .object({ conversationIds: z.array(z.string()).catch([]) })
  .catch({ conversationIds: [] })
  .transform((body) => body.conversationIds);

/**
 * One of the conversation's queued composer messages (plan 41 §3.6). §14
 * leaves its shape open (`{...}`); the UI reads only what the chip shows — its
 * id (to cancel it), the text, how many files ride with it, its slash command
 * — and tolerates anything else.
 */
const toQueuedMessageFields = (raw: Record<string, unknown>) => ({
  id: wfNullableString(raw.id),
  content: wfString(raw.content),
  attachmentCount: Array.isArray(raw.attachments) ? raw.attachments.length : 0,
  commandName: wfNullableString(wfRecord(raw.command).name),
  queuedAt: atEpochMs(atField(raw, "queued_at", "queuedAt", "created_at", "createdAt")),
});
const toQueuedMessage = (raw: unknown) =>
  raw && typeof raw === "object" && !Array.isArray(raw)
    ? toQueuedMessageFields(raw as Record<string, unknown>)
    : null;
export type QueuedMessage = NonNullable<ReturnType<typeof toQueuedMessage>>;

/** The whole queue, oldest first; anything that is not a list reads as empty. */
const toQueuedMessages = (raw: unknown): QueuedMessage[] =>
  Array.isArray(raw)
    ? raw.map(toQueuedMessage).filter((message): message is QueuedMessage => message !== null)
    : [];

/**
 * `POST /runs/{user}/start` with `queue_if_busy`: either a started run (the
 * usual body, mapped by the api layer) or the 202 `{queued, queued_messages}`
 * — the whole queue, the new message last.
 */
export const InferenceStartOrQueueSchema = z.record(z.string(), z.unknown()).transform((raw) =>
  raw.queued === true
    ? {
        queued: true as const,
        queuedMessages: toQueuedMessages(atField(raw, "queued_messages", "queuedMessages")),
      }
    : { queued: false as const, body: raw },
);

/**
 * Ask agent on a selection in the canvas (plan 44, Phase 4.3): the passage a
 * user message asks the agent to change, in the canvas document `path` at
 * `version`, under `headingPath` (outermost first). The message's `content`
 * is the instruction too. The bounds are the bridge's (`MessageIn.canvasEdit`).
 * `commentId` (plan 44 v2) is the comment thread an `@agent` comment sent it
 * from — always the thread, never a reply; absent for a plain Ask agent.
 */
const CANVAS_EDIT_PRESETS = ["shorter", "longer", "formal", "simpler", "polish"] as const;
export type CanvasEditPreset = (typeof CANVAS_EDIT_PRESETS)[number];
/** A canonical UUID (a comment thread's id), as the bridge validates `canvasEdit.commentId`. */
const CANVAS_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const CANVAS_EDIT_LIMITS = {
  selection: 8000,
  instruction: 2000,
  headings: 6,
  heading: 200,
} as const;

/**
 * `messages.canvas_edit` on a read: only a well-formed request survives,
 * anything else is null — it becomes a chip that opens the document, so a
 * junk path must never reach the canvas route.
 */
export const toCanvasEdit = (raw: unknown) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const path = record.path;
  const version = record.version;
  const selection = record.selection;
  const instruction = record.instruction;
  if (typeof path !== "string" || !isCanvasDocumentPath(path)) return null;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return null;
  if (typeof selection !== "string" || !selection || selection.length > CANVAS_EDIT_LIMITS.selection)
    return null;
  if (
    typeof instruction !== "string" ||
    !instruction ||
    instruction.length > CANVAS_EDIT_LIMITS.instruction
  )
    return null;
  const headings = atField(record, "headingPath", "heading_path");
  const preset = record.preset;
  // Plan 44 v2: the comment thread an `@agent` request came from (its UUID).
  const commentId = atField(record, "commentId", "comment_id");
  return {
    path,
    version,
    selection,
    headingPath: (Array.isArray(headings) ? headings : [])
      .filter((heading): heading is string => typeof heading === "string" && heading.length > 0)
      .slice(0, CANVAS_EDIT_LIMITS.headings)
      .map((heading) => heading.slice(0, CANVAS_EDIT_LIMITS.heading)),
    instruction,
    ...(typeof preset === "string" && (CANVAS_EDIT_PRESETS as readonly string[]).includes(preset)
      ? { preset: preset as CanvasEditPreset }
      : {}),
    ...(typeof commentId === "string" && CANVAS_UUID.test(commentId)
      ? { commentId: commentId.toLowerCase() }
      : {}),
  };
};
export type CanvasEditRef = NonNullable<ReturnType<typeof toCanvasEdit>>;

/**
 * `messages.task_notice` (plan 41 §14.4): what the notice row of a wake-up
 * says — which task, how it ended, how long it took. Null for anything else.
 */
/** The parts an answer's context is sorted into (agents' `context_breakdown.PARTS`), in display order. */
const CONTEXT_PARTS = [
  "instructions",
  "platform",
  "personalization",
  "memory",
  "skills",
  "subagents",
  "tools",
  "mcp",
  "messages",
  "replies",
  "tool_results",
  "summary",
] as const;
export type ContextPartName = (typeof CONTEXT_PARTS)[number];

/** One part of a context and the tokens it took (the parts add up to the total). */
export type ContextPart = { part: ContextPartName; tokens: number };

// An answer's context breakdown, kept to the known parts with whole, non-negative
// counts — anything else from the wire is dropped. Undefined when nothing is left.
export const toContextBreakdown = (value: unknown): ContextPart[] | undefined => {
  if (!Array.isArray(value)) return undefined;
  const known = new Set<string>(CONTEXT_PARTS);
  const parts = new Map<ContextPartName, number>();
  for (const item of value.slice(0, CONTEXT_PARTS.length)) {
    if (!item || typeof item !== "object") continue;
    const { part, tokens } = item as Record<string, unknown>;
    if (typeof part !== "string" || !known.has(part) || parts.has(part as ContextPartName)) continue;
    if (typeof tokens !== "number" || !Number.isInteger(tokens) || tokens < 0) continue;
    parts.set(part as ContextPartName, tokens);
  }
  const out = CONTEXT_PARTS.filter((part) => parts.has(part)).map((part) => ({ part, tokens: parts.get(part)! }));
  return out.length ? out : undefined;
};

export const toTaskNotice = (raw: unknown) => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const taskId = wfString(atField(record, "task_id", "taskId"));
  if (!taskId) return null;
  const duration = atField(record, "duration_ms", "durationMs");
  const conversationId = wfString(atField(record, "conversation_id", "conversationId"));
  return {
    taskId,
    name: wfString(record.name, "sub-agent") || "sub-agent",
    status: wfOneOf(ASYNC_TASK_STATUSES, record.status, "success"),
    durationMs: typeof duration === "number" && duration >= 0 ? duration : null,
    // What the sub-agent wrote: a message (`running`: it works on), or its report.
    ...(wfString(record.text) ? { text: wfString(record.text) } : {}),
    // A conversation the agent had started finished: `name` is its title.
    ...(conversationId ? { conversationId } : {}),
  };
};
export type TaskNotice = NonNullable<ReturnType<typeof toTaskNotice>>;

/** One of the user's own groups in the sidebar. `workflowIds` may name a workflow that is gone. */
const toConversationGroup = (raw: Record<string, unknown>) => ({
  id: wfString(raw.id),
  name: wfString(raw.name),
  workflowIds: Array.isArray(raw.workflowIds)
    ? raw.workflowIds.filter((id): id is string => typeof id === "string")
    : [],
});
export type ConversationGroup = ReturnType<typeof toConversationGroup>;
export const ConversationGroupSchema = z.record(z.string(), z.unknown()).transform(toConversationGroup);
/** The groups from top to bottom, as the bridge sends them. */
const toConversationGroups = (raw: unknown): ConversationGroup[] =>
  wfRecords(raw).map(toConversationGroup).filter((group) => group.id);
export const ConversationGroupsSchema = z.array(z.unknown()).transform(toConversationGroups);

/**
 * One frame of the conversation channel, or null for anything unrecognised.
 * Runs and conversation rows stay raw records here, mapped by the same
 * transforms as every other one (in the api layer — this module imports
 * nothing app-level).
 */
export const toConversationChannelFrame = (raw: unknown) => {
  const frame = wfRecord(raw);
  if (frame.type === "task") {
    const task = toAsyncTask(wfRecord(frame.task));
    if (!task.taskId) return null;
    return {
      type: "task" as const,
      event: wfOneOf(ASYNC_TASK_FRAME_EVENTS, frame.event, "TASK_STATUS"),
      task,
    };
  }
  if (frame.type === "task_activity") {
    const taskId = wfString(atField(frame, "task_id", "taskId"));
    const activity = wfRecord(frame.activity);
    if (!taskId) return null;
    if (activity.kind === "writing") {
      return { type: "task_activity" as const, taskId, activity: { kind: "writing" as const } };
    }
    const name = wfString(activity.name);
    if (activity.kind !== "tool" || !name) return null;
    return { type: "task_activity" as const, taskId, activity: { kind: "tool" as const, name, args: wfRecord(activity.args) } };
  }
  if (frame.type === "run_started") {
    const run = wfRecord(frame.run);
    if (typeof run.id !== "string" || !run.id) return null;
    // Extension to §14.4: whether this run is the queued message going out, so
    // the queued chip can clear on it. Optional — the `queue: null` frame
    // clears the chip either way.
    const fromQueue = frame.from_queue === true || frame.fromQueue === true;
    return { type: "run_started" as const, run, fromQueue };
  }
  if (frame.type === "queue") {
    return {
      type: "queue" as const,
      queuedMessages: toQueuedMessages(atField(frame, "queued_messages", "queuedMessages")),
    };
  }
  if (frame.type === "conversations") {
    const rows = wfRecords(frame.conversations).filter((row) => typeof row.id === "string" && row.id);
    if (!rows.length) return null;
    const run = wfRecord(frame.run);
    return {
      type: "conversations" as const,
      conversations: rows,
      run: typeof run.id === "string" && run.id ? run : null,
    };
  }
  // The person's list (carried here too, whichever conversation is open).
  if (frame.type === "conversation") {
    const conversation = wfRecord(frame.conversation);
    if (typeof conversation.id !== "string" || !conversation.id) return null;
    return { type: "conversation" as const, conversation, waiting: typeof frame.waiting === "boolean" ? frame.waiting : null };
  }
  if (frame.type === "conversation_removed") {
    const conversationId = wfString(atField(frame, "conversation_id", "conversationId"));
    return conversationId ? { type: "conversation_removed" as const, conversationId } : null;
  }
  if (frame.type === "conversation_groups" && Array.isArray(frame.groups)) {
    return { type: "conversation_groups" as const, groups: toConversationGroups(frame.groups) };
  }
  if (frame.type === "scheduled_task") {
    const task = wfRecord(frame.task);
    return typeof task.id === "string" && task.id ? { type: "scheduled_task" as const, task } : null;
  }
  if (frame.type === "scheduled_task_removed") {
    const taskId = wfString(atField(frame, "task_id", "taskId"));
    return taskId ? { type: "scheduled_task_removed" as const, taskId } : null;
  }
  return null;
};

/**
 * One frame of a task's own socket (the drill-down), or null. `snapshot` may
 * carry the task and its event log so far; `event` carries one AG-UI event,
 * exactly as the normalizer emits it for a top-level run, with the stream id
 * the client resumes from.
 */
export const toTaskSocketFrame = (raw: unknown) => {
  const frame = wfRecord(raw);
  const embeddedTask = () => {
    const task = toAsyncTask(wfRecord(frame.task));
    return task.taskId ? task : null;
  };
  if (frame.type === "snapshot") {
    // `events` is the whole log so far when present (a settled task, read from
    // the mirror). A live task's snapshot may carry only the task, its events
    // following as `event` frames: null then, so the node is not wiped on a
    // reconnect that resumes after `since`.
    const events = atField(frame, "events", "raw_events", "rawEvents");
    return {
      type: "snapshot" as const,
      task: embeddedTask(),
      events: Array.isArray(events)
        ? wfRecords(events).filter((event) => typeof event.type === "string")
        : null,
    };
  }
  if (frame.type === "event") {
    const event = wfRecord(frame.event);
    if (typeof event.type !== "string") return null;
    const seq = frame.seq;
    return {
      type: "event" as const,
      seq: typeof seq === "string" || typeof seq === "number" ? String(seq) : null,
      event,
    };
  }
  if (frame.type === "terminal") {
    return {
      type: "terminal" as const,
      status: ASYNC_TASK_STATUSES.includes(frame.status as AsyncTaskStatus)
        ? (frame.status as AsyncTaskStatus)
        : null,
      task: embeddedTask(),
    };
  }
  return null;
};
export type TaskSocketFrame = NonNullable<ReturnType<typeof toTaskSocketFrame>>;

// ---------------------------------------------------------------------------
// Inline citations (plan 42 §3.8) — a source a search tool really returned.
// The same shape arrives three ways: inside the run's `SOURCES` custom event,
// in the conversation's durable list (`GET …/{conversation_id}/sources`), and
// replayed from a settled message's event log. Search results are untrusted
// input, so the contract is enforced here too, not only agents-side: the id is
// short lowercase hex, the URL is http(s) only (never `javascript:` / `data:`),
// and the strings are capped and stripped of control characters. They are
// only ever rendered as plain text.
// ---------------------------------------------------------------------------
const CITATION_SOURCE_ID_PATTERN = /^[0-9a-f]{6,8}$/;
const CITATION_URL_MAX = 2048;

/** True for an absolute http(s) URL — the only kind a citation may link to. */
export const isHttpUrl = (value: string): boolean => {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
};

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]+/g;
const citationText = (max: number) =>
  z
    .string()
    .nullish()
    .transform((value) => (value ?? "").replace(CONTROL_CHARS, " ").replace(/\s+/g, " ").trim().slice(0, max));

export const CitationSourceSchema = z.object({
  id: z.string().regex(CITATION_SOURCE_ID_PATTERN),
  url: z.string().trim().max(CITATION_URL_MAX).refine(isHttpUrl, "a source URL must be http(s)"),
  title: citationText(300),
  snippet: citationText(300),
  tool: citationText(100),
});
export type CitationSource = z.infer<typeof CitationSourceSchema>;

/** Every valid source in `value`; a malformed entry is dropped, never the whole list. */
export const toCitationSources = (value: unknown): CitationSource[] => {
  if (!Array.isArray(value)) return [];
  return value.flatMap((raw) => {
    const parsed = CitationSourceSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
};

// `{"sources": [...]}` from the bridge, unwrapped to the list.
export const ConversationSourcesSchema = z
  .record(z.string(), z.unknown())
  .transform((raw) => toCitationSources(raw.sources));

// Where one version of a live page is served, and until when. Only our own
// path is ever put in a frame; `expiresAt` becomes a time in ms.
export const LivePageAddressSchema = z.object({
  url: z.string().regex(LIVE_PAGE_ADDRESS),
  expiresAt: z
    .string()
    .refine((value) => !Number.isNaN(Date.parse(value)))
    .transform((value) => Date.parse(value)),
});
export type LivePageAddress = z.output<typeof LivePageAddressSchema>;

// What a live page may send the app. Text for the message box:
export const LivePageMessageSchema = z.strictObject({
  type: z.literal("magenticx:send-to-chat"),
  text: z.string(),
});

/** A page's words as one plain line: no control or invisible formatting characters, cut at `limit`. */
const pageLine = (limit: number) =>
  z
    .string()
    // Far more than is kept, so a huge text costs nothing to clean.
    .transform((text) => {
      const line = text.slice(0, limit * 10).replace(/[\p{C}\p{Z}\s]+/gu, " ").trim();
      return [...line].slice(0, limit).join("").trim() || null;
    })
    .nullable()
    .catch(null);

// …and that its code broke (the script the bridge adds to the page tells).
// The page can post the same with anything in it, so what is not as agreed is
// unknown (null), never a reason to trust the rest less or more.
export const LivePageErrorSchema = z.object({
  type: z.literal("magenticx:page-error"),
  message: pageLine(LIVE_PAGE_ERROR_LIMITS.message),
  file: pageLine(LIVE_PAGE_ERROR_LIMITS.file),
  line: z.number().int().positive().nullable().catch(null),
});
export type LivePageError = z.output<typeof LivePageErrorSchema>;

// Where in a page the user is: its file, the nearest heading, the headings on screen.
const pagePlace = {
  file: pageLine(PAGE_ASK_LIMITS.file),
  section: pageLine(PAGE_ASK_LIMITS.section),
  inView: z
    .array(z.unknown())
    .catch([])
    .transform((headings) =>
      headings
        .slice(0, PAGE_ASK_LIMITS.inView)
        .flatMap((heading) => pageLine(PAGE_ASK_LIMITS.heading).parse(heading) ?? []),
    ),
};
// One part of a page. A share leaves `path` and `html` out, so they may be empty.
const pageElement = z.object({
  kind: z.enum(PAGE_ELEMENT_KINDS).catch("other"),
  label: pageLine(PAGE_ASK_LIMITS.label),
  path: pageLine(PAGE_ASK_LIMITS.path).transform((path) => path ?? ""),
  html: pageLine(PAGE_ASK_LIMITS.html).transform((html) => html ?? ""),
});
export type LivePageElement = z.output<typeof pageElement>;

// What the page's script tells the ask bar (plans/live-pages-ask.md). The page's
// own code can post the same, so each is cleaned and cut like the error above.
/** A part of the page was picked: with the pick button, or with a right click. */
export const LivePagePickedSchema = z.object({
  type: z.literal("magenticx:page-picked"),
  by: z.enum(["pick", "menu"]),
  at: z.object({ x: z.number(), y: z.number() }),
  ...pagePlace,
  element: pageElement,
});
export type LivePagePicked = z.output<typeof LivePagePickedSchema>;
/** Escape was pressed in the page while picking. */
export const LivePagePickOffSchema = z.object({ type: z.literal("magenticx:page-pick-off") });
/** The page was pressed or scrolled under an open menu. */
export const LivePagePressSchema = z.object({ type: z.literal("magenticx:page-press") });
/** The answer to `page-where`, with the question's number. */
export const LivePageHereSchema = z.object({
  type: z.literal("magenticx:page-here"),
  id: z.number().int(),
  ...pagePlace,
});
export type LivePagePlace = Pick<z.output<typeof LivePageHereSchema>, "file" | "section" | "inView">;

const PageAskSchema = z.object({
  versionId: z.string().regex(CANVAS_UUID),
  folder: z.string().min(1).max(200),
  version: z.number().int().positive(),
  title: pageLine(PAGE_ASK_LIMITS.title).pipe(z.string()),
  ...pagePlace,
  element: pageElement.nullable().catch(null),
});
export type PageAskRef = z.output<typeof PageAskSchema>;

/**
 * `messages.page_ask` on a read: which part of which live page a user message
 * is about. Anything but a well-formed one is null, since it becomes a quote
 * that opens the page.
 */
export const toPageAsk = (raw: unknown): PageAskRef | null => {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const ask = PageAskSchema.safeParse({
    ...record,
    versionId: atField(record, "versionId", "version_id"),
    inView: atField(record, "inView", "in_view"),
  });
  return ask.success ? ask.data : null;
};

// `{"mode": …}` from the approval-mode routes (plan 39).
export const ApprovalModeResponseSchema = z.object({
  mode: z.enum(["always_ask", "ask_changes", "ask_selected", "autopilot"]),
});

// `{"allowedTools": […]}`: the tools that no longer ask in a conversation, as tool keys.
export const AllowedToolsResponseSchema = z.object({ allowedTools: z.array(z.string()) });

// ------------------------------------------------------
// Get started checklist (the onboarding section of the user's preferences)
// ------------------------------------------------------
/** The Get started lessons, in the card's order. The bridge holds the same allowlist. */
export const OnboardingLessonIdSchema = z.enum([
  "provider",
  "chat",
  "agent",
  "automation",
  "plugin",
  "files",
  "personalize",
]);
/** How a lesson ended; a lesson not yet met has no entry. */
export const OnboardingLessonStateSchema = z.enum(["done", "skipped"]);

// `{"lessons": {...}, "hidden": bool}` from GET/PATCH /preferences/{user}/onboarding.
// Lenient on the lessons: an id or state this build does not know (a newer
// bridge) is dropped rather than failing the whole card.
/**
 * `GET`/`PUT /preferences/{user}/ui-language` (plan 54): the interface
 * language, or null for "Auto" (follow the browser). A code this build does
 * not ship reads as null, never an error.
 */
export const UiLanguageStateSchema = z.object({
  uiLanguage: z.enum(["en", "el", "de", "es", "fr", "it", "pt"]).nullable().catch(null),
});

// GET/PUT /preferences/{user}/auto-archive: the months a chat may stay unused; 0 = never.
export const AutoArchiveSchema = z.object({
  autoArchiveMonths: z.union([z.literal(0), z.literal(1), z.literal(3), z.literal(6)]),
});
export type AutoArchiveMonths = z.infer<typeof AutoArchiveSchema>["autoArchiveMonths"];

// GET /conversations/{user}/archived/months and /shares/months: the groups of
// the Archived chats and Shared links pages ("2026-12", newest first).
const MonthCountSchema = z.object({ month: z.string(), count: z.number() });
export type MonthCount = z.infer<typeof MonthCountSchema>;
export const ArchivedMonthsSchema = z.object({ total: z.number(), months: z.array(MonthCountSchema) });
export type ArchivedMonths = z.infer<typeof ArchivedMonthsSchema>;
export const ShareMonthsSchema = z.object({
  activeTotal: z.number(),
  endedTotal: z.number(),
  active: z.array(MonthCountSchema),
  ended: z.array(MonthCountSchema),
});
export type ShareMonths = z.infer<typeof ShareMonthsSchema>;
/** The Mermaid diagrams a PDF export would hold: this browser draws them, the PDF has no Mermaid of its own. */
export const PdfDiagramsSchema = z.object({
  diagrams: z.array(z.object({ id: z.string(), source: z.string() })),
});
export type PdfDiagram = z.infer<typeof PdfDiagramsSchema>["diagrams"][number];
/** One of them drawn: a PNG in base64. */
export type PdfDiagramImage = { id: string; data: string };
/** The two tabs of the Shared links page. */
export type ShareState = "active" | "ended";

export const OnboardingStateSchema = z.object({
  lessons: z
    .record(z.string(), z.unknown())
    .catch({})
    .transform((raw) => {
      const lessons: Partial<
        Record<z.infer<typeof OnboardingLessonIdSchema>, z.infer<typeof OnboardingLessonStateSchema>>
      > = {};
      for (const [id, state] of Object.entries(raw)) {
        const lesson = OnboardingLessonIdSchema.safeParse(id);
        const ended = OnboardingLessonStateSchema.safeParse(state);
        if (lesson.success && ended.success) lessons[lesson.data] = ended.data;
      }
      return lessons;
    }),
  hidden: z.boolean().catch(false),
});
