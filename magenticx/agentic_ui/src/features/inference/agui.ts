/**
 * Wire contracts for the custom AG-UI events the agents service emits.
 *
 * Scope note: this module describes event *payloads* only (the `*PayloadSchema`
 * values). It deliberately does NOT wrap them in `CustomEventSchema.extend({...})`
 * envelopes or a discriminated union over all of them. Such a union existed and
 * was never executed — the timeline reducer validates payloads individually at
 * the point it handles each event — which made it a second, silent description
 * of the event vocabulary that could drift from the reducer without any test or
 * type error catching it. One description, in one place: `applyEvent` in
 * `timeline.ts` decides which events exist; this file says what their payloads
 * look like. Add the payload schema here and the branch there, nothing else.
 */
import { z } from "zod";

import { LIVE_PAGE_VERSION_ID } from "@/shared/lib/livePages";

export * from "@ag-ui/core";

export const HITL_INTERRUPT_EVENT_TYPE = "HITL_INTERRUPT" as const;
const PLAN_SNAPSHOT_EVENT_TYPE = "PLAN_SNAPSHOT" as const;
export const TASK_SUBAGENT_EVENT_TYPE = "TASK_SUBAGENT" as const;
export const SUBAGENT_EVENT_TYPE = "SUBAGENT_EVENT" as const;
export const SUBAGENT_COMPLETED_EVENT_TYPE = "SUBAGENT_COMPLETED" as const;
export const BEFORE_AGENT_EVENT_TYPE = "BEFORE_AGENT_EVENT" as const;
export const TOKEN_USAGE_EVENT_TYPE = "TOKEN_USAGE" as const;
export const PRESENT_ARTIFACT_EVENT_TYPE = "PRESENT_ARTIFACT" as const;
export const RENDER_CHART_EVENT_TYPE = "RENDER_CHART" as const;
export const CONTEXT_COMPACTION_EVENT_TYPE = "CONTEXT_COMPACTION" as const;
// A workflow build's card (plan 50 §3.8.5): its progress, then its draft tile.
export const WORKFLOW_BUILD_EVENT_TYPE = "WORKFLOW_BUILD" as const;
export const WORKFLOW_DRAFT_EVENT_TYPE = "WORKFLOW_DRAFT" as const;
// Deep research's card events (plan 06): its progress, and the report its tile opens.
export const RESEARCH_PROGRESS_EVENT_TYPE = "RESEARCH_PROGRESS" as const;
export const RESEARCH_REPORT_EVENT_TYPE = "RESEARCH_REPORT" as const;
// A live page the agent makes: the build began, and one version of it is ready.
export const PAGE_STARTED_EVENT_TYPE = "PAGE_STARTED" as const;
export const PAGE_READY_EVENT_TYPE = "PAGE_READY" as const;
// The bridge cancelled a run that waited on the user past its command's pause limit (plan 06).
export const BRIDGE_RUN_EXPIRED_EVENT_TYPE = "BRIDGE_RUN_EXPIRED" as const;
// Async sub-agents (plan 41 §14.4), inside a run's own stream.
export const TASK_LAUNCHED_EVENT_TYPE = "TASK_LAUNCHED" as const;
export const TASK_SETTLED_INLINE_EVENT_TYPE = "TASK_SETTLED_INLINE" as const;
// In a task's own stream: the message that made a finished task go on.
export const TASK_INPUT_EVENT_TYPE = "TASK_INPUT" as const;
// A message from an agent one step away, where the run read it (plan 56).
export const TASK_MESSAGE_EVENT_TYPE = "TASK_MESSAGE" as const;
// Steering (SSE plan, phase 5): a message the user sent while the run worked,
// read by the run at its next step.
export const USER_INTERJECTION_EVENT_TYPE = "USER_INTERJECTION" as const;
// Inline citations (plan 42): the sources one search-tool call returned.
const SOURCES_EVENT_TYPE = "SOURCES" as const;
export const SOURCES_EVENT_NAMES = [SOURCES_EVENT_TYPE, "sources"] as const;
// A running `execute` call's output, live only (the bridge never stores it):
// `{toolCallId, stream: "stdout" | "stderr", text}`, replaced by the call's result.
export const TOOL_OUTPUT_DELTA_EVENT_TYPE = "TOOL_OUTPUT_DELTA" as const;
// A call whose result is a card of its own, while the model writes it; live only (never stored).
export const TOOL_DRAFT_EVENT_TYPE = "TOOL_DRAFT" as const;

export const PLAN_SNAPSHOT_EVENT_NAMES = [PLAN_SNAPSHOT_EVENT_TYPE, "plan_snapshot"] as const;

// Nullable fields below use .nullish(), never .optional(): the agents-service
// emitter serializes payloads with Pydantic model_dump(), which writes unset
// Optionals as explicit nulls — .optional() rejects null and would silently
// drop the whole event at safeParse.
const MetadataSchema = z.record(z.string(), z.any());

// ------------------------------------------------------
// HITL Interrupt
// ------------------------------------------------------
export const HITLInterruptPayloadSchema = z.object({
  thread_id: z.string(),
  interrupt: z.any(),
  metadata: MetadataSchema.nullish(),
});

// ------------------------------------------------------
// ask_user — the agent's clarifying questions, raised as a HITL interrupt
// whose value is {type: "ask_user", questions: [...]}; the resume carries
// {answers: [...]}, which BRIDGE_HITL_RESOLVED echoes. Loose on purpose: a
// model wrote these, so `features/inference/hitl.ts` trims, drops and caps
// rather than rejecting the whole interrupt over one bad entry.
// ------------------------------------------------------
const ASK_USER_INTERRUPT_TYPE = "ask_user" as const;

export const AskUserPayloadSchema = z.object({
  type: z.literal(ASK_USER_INTERRUPT_TYPE),
  questions: z.array(z.unknown()).nullish(),
});

export const AskUserQuestionSchema = z.object({
  id: z.union([z.string(), z.number()]).nullish(),
  question: z.string(),
  options: z.array(z.unknown()).nullish(),
  multiple: z.boolean().nullish(),
  /** The agent cannot go on without the answer: no skip is offered for it. */
  required: z.boolean().nullish(),
});

export const AskUserAnswerSchema = z.object({
  id: z.union([z.string(), z.number()]),
  selected: z.array(z.unknown()).nullish(),
  text: z.string().nullish(),
});

// ------------------------------------------------------
// Plan Snapshot
// ------------------------------------------------------
// Declared in shared/lib/schemas.ts (a zod-only leaf) so shared/lib/types can
// name PlanSnapshot without importing from features/. Re-exported here so the
// AG-UI consumers keep one import site for event payloads.
export {
  PlanSnapshotSchema,
  type PlanItemStatus,
  type PlanSnapshot,
} from "@/shared/lib/schemas";

// ------------------------------------------------------
// SubAgent
// ------------------------------------------------------
export const TaskSubAgentPayloadSchema = z.object({
  task_id: z.string(),
  subagent_type: z.string(),
  description: z.string(),
});

export const SubAgentPayloadSchema = z.object({
  task_id: z.string(),
  namespace: z.array(z.string()),
  event: z.record(z.string(), z.any()),
});

// A delegated sub-agent returned (the orchestrator got its `task` result).
// `task_id` is the `task` tool-call id; `namespace` the sub-agent's LangGraph
// namespace path when the service had bound it — the UI resolves either.
export const SubAgentCompletedPayloadSchema = z.object({
  task_id: z.string(),
  status: z.string().nullish(),
  namespace: z.array(z.string()).nullish(),
  started_at: z.number().nullish(),
  ended_at: z.number().nullish(),
});

// ------------------------------------------------------
// Async sub-agent tasks (plan 41) — a run started a background task
// (`start_async_task` returned), or a task's result was pulled into this busy
// run instead of waking the orchestrator with a run of its own.
// ------------------------------------------------------
export const TaskLaunchedPayloadSchema = z.object({
  task_id: z.string().min(1),
  name: z.string().nullish(),
  description: z.string().nullish(),
  // "update": a message made a finished task go on (shown as "Updated task").
  action: z.enum(["start", "update"]).catch("start").optional(),
});

export const TaskInputPayloadSchema = z.object({
  text: z.string().min(1),
});

export const TaskMessagePayloadSchema = z.object({
  message_id: z.string().min(1),
  task_id: z.string().min(1),
  name: z.string().nullish(),
  sender: z.enum(["parent", "subagent"]),
  text: z.string().min(1),
});

export const UserInterjectionPayloadSchema = z.object({
  text: z.string().min(1),
  queued_at: z.string().nullish(),
});

export const TaskSettledInlinePayloadSchema = z.object({
  task_id: z.string().min(1),
  name: z.string().nullish(),
  status: z.string().nullish(),
  text: z.string().nullish(),
});

// ------------------------------------------------------
// Token Usage — per-AI-message token counts, plus the call's model, latency
// and context occupancy (stamped by the agents' UsageMetricsMiddleware)
// ------------------------------------------------------
export const TokenUsagePayloadSchema = z.object({
  input_tokens: z.number().nullish(),
  output_tokens: z.number().nullish(),
  total_tokens: z.number().nullish(),
  input_token_details: MetadataSchema.nullish(),
  output_token_details: MetadataSchema.nullish(),
  message_id: z.string().nullish(),
  model: z.string().nullish(),
  latency_ms: z.number().nullish(),
  context_window: z.number().nullish(),
  context_tokens: z.number().nullish(),
  context_breakdown: z.array(z.unknown()).nullish(),
  context_percent: z.number().nullish(),
  compaction_percent: z.number().nullish(),
  // Why the provider ended the call; `truncated` when it hit the output-token
  // ceiling (the reply is cut off, though nothing failed).
  finish_reason: z.string().nullish(),
  truncated: z.boolean().nullish(),
  // "compaction" on the summary call of an automatic compaction (plan 34).
  purpose: z.string().nullish(),
});

// ------------------------------------------------------
// Context compaction — the main agent compacted its context mid-answer
// (plan 34). `started` with the summary call, `done` with the reply after it.
// ------------------------------------------------------
export const ContextCompactionPayloadSchema = z.object({
  phase: z.enum(["started", "done"]),
  trigger: z.string().nullish(),
  tokens_before: z.number().nullish(),
  tokens_after: z.number().nullish(),
  freed: z.number().nullish(),
  window: z.number().nullish(),
  summarized_messages: z.number().nullish(),
  kept_messages: z.number().nullish(),
});

// ------------------------------------------------------
// Present Artifact (agent-designated deliverable)
// ------------------------------------------------------
export const PresentArtifactPayloadSchema = z.object({
  artifact_id: z.string(),
  path: z.string(),
  filename: z.string(),
  title: z.string(),
  summary: z.string().nullish(),
  mime: z.string().nullish(),
  status: z.string().nullish(),
});

// ------------------------------------------------------
// Sources (plan 42 §3.8) — one search-tool call's results, each with the id
// the model cites it by. The list is kept loose here and each entry is checked
// on its own (`toCitationSources`): one malformed or non-http source is
// dropped, never the whole event.
// ------------------------------------------------------
export const SourcesPayloadSchema = z.object({
  tool_call_id: z.string().nullish(),
  sources: z.array(z.unknown()),
});

// ------------------------------------------------------
// Render Chart (agent-drawn inline chart)
// ------------------------------------------------------
// The agents service normalizes the payload before emitting — rows are already
// bounded, numerically coerced, and projected to xKey + the series keys — so
// this contract validates the shape rather than re-parsing the data. A row
// value is number | null (a null is a real gap) or a string (the category).
const ChartSeriesSchema = z.object({
  key: z.string(),
  label: z.string(),
  // Composed charts only; absent elsewhere, hence nullish rather than required.
  type: z.enum(["bar", "line", "area"]).nullish(),
  axis: z.enum(["left", "right"]).nullish(),
});

export const RenderChartPayloadSchema = z.object({
  chart_id: z.string(),
  type: z.enum(["bar", "line", "area", "pie", "radar", "radial", "scatter", "composed"]),
  title: z.string(),
  subtitle: z.string().nullish(),
  x_key: z.string(),
  series: z.array(ChartSeriesSchema).min(1),
  data: z.array(z.record(z.string(), z.union([z.string(), z.number(), z.null()]))).min(1),
  // Reconciled against `type` agents-side before emission, so an inapplicable
  // flag is already false here. Nullish so an older event still parses.
  stacked: z.boolean().nullish(),
  horizontal: z.boolean().nullish(),
  show_values: z.boolean().nullish(),
});

// ------------------------------------------------------
// Workflow build card (plan 50 §3.8.5)
// ------------------------------------------------------
// Card events are camelCase with nulls dropped (the agents service's
// `card_value`), so absent fields are optional; nullish still accepts a null.
const WORKFLOW_BUILD_STAGES = ["asking", "planning", "building", "checking", "approving", "done", "failed"] as const;

const WorkflowBuildGraphSchema = z.object({
  nodes: z
    .array(
      z.object({
        id: z.string(),
        kind: z.string(),
        label: z.string().nullish(),
        // Since 2027-01; what it cannot read it leaves out, so the board is still drawn.
        uses: z
          .object({
            cron: z.string().max(128),
            everySeconds: z.number().int().positive(),
            runAt: z.string().max(128),
            tool: z.string().max(128),
            model: z.string().max(128),
            host: z.string().max(128),
          })
          .partial()
          .nullish()
          .catch(null),
      }),
    )
    .max(200),
  edges: z
    .array(z.object({ source: z.string(), target: z.string(), branch: z.string().nullish() }))
    .max(400),
});

export const WorkflowBuildPayloadSchema = z.object({
  buildId: z.string().min(1),
  workflowId: z.string().nullish(),
  stage: z.enum(WORKFLOW_BUILD_STAGES),
  log: z.object({ ts: z.number(), text: z.string().max(300) }).nullish(),
  graph: WorkflowBuildGraphSchema.nullish(),
  progress: z.number().min(0).max(1),
  /** A workflow the user already saved, changed by this build. */
  existing: z.boolean().nullish(),
  /** A step the agent is trying on its own, or how that went. */
  test: z.object({ stepId: z.string().min(1).max(64), status: z.enum(["running", "passed", "failed"]) }).nullish(),
});

export const WorkflowDraftPayloadSchema = z.object({
  buildId: z.string().min(1),
  workflowId: z.string().min(1),
  name: z.string().max(120),
  steps: z.number().int().min(0),
  issues: z
    .array(
      z.object({
        nodeId: z.string().nullish(),
        path: z.string().nullish(),
        message: z.string(),
        severity: z.enum(["error", "warning"]).nullish(),
      }),
    )
    .max(50)
    .nullish(),
  assumptions: z.array(z.string()).max(10).nullish(),
  summary: z.string().nullish(),
  status: z.enum(["done", "finished_with_issues", "stopped"]),
  existing: z.boolean().nullish(),
  /** Absent on an answer from before the one approval: its draft was left to review. */
  approval: z.enum(["waiting", "approved", "declined", "not_asked"]).nullish(),
  live: z.boolean().nullish(),
  /** When its schedule runs next, ISO in UTC. */
  nextRun: z.string().nullish(),
  /** What only the user can give before it can go live, one sentence each. */
  needs: z.array(z.string()).max(50).nullish(),
});

// ------------------------------------------------------
// Deep research card (plan 06 §5)
// ------------------------------------------------------
// camelCase, nulls dropped (the agents service's `card_value`), like the
// workflow build's card. Nullish everywhere a field may be absent; a
// malformed event is skipped whole by the fold, never half-applied.
/** The card's stages: it exists only from the research's start (the plan started) on. */
const RESEARCH_STAGES = [
  "searching",
  "reading",
  "writing",
  "done",
  "failed",
] as const;
const RESEARCH_LOG_KINDS = ["plan", "search", "read", "note", "write", "budget", "error"] as const;
/** Research (the standard budget) or Deep research (the larger one): set by the run's command. */
const RESEARCH_MODES = ["research", "deep"] as const;
const RESEARCH_EXHAUSTED_BY = ["sources", "tool_calls", "time", "tokens"] as const;

const ResearchCountersSchema = z.object({
  sources: z.number().int().min(0),
  toolCalls: z.number().int().min(0),
  elapsedS: z.number().min(0),
  outputTokens: z.number().int().min(0),
});

const ResearchLimitsSchema = z.object({
  sources: z.number().int().min(1),
  toolCalls: z.number().int().min(1),
  seconds: z.number().min(1),
  outputTokens: z.number().int().min(1),
});

export const ResearchProgressPayloadSchema = z.object({
  researchId: z.string().min(1).max(64),
  documentPath: z.string().max(400).nullish(),
  title: z.string().max(120).nullish(),
  stage: z.enum(RESEARCH_STAGES),
  log: z
    .object({ ts: z.number(), text: z.string().min(1).max(400), kind: z.enum(RESEARCH_LOG_KINDS).nullish() })
    .nullish(),
  plan: z
    .object({
      questions: z
        .array(
          z.object({
            id: z.string().max(16),
            text: z.string().min(1).max(200),
            status: z.enum(["pending", "active", "done", "skipped"]).nullish(),
          }),
        )
        .max(12),
      note: z.string().max(500).nullish(),
    })
    .nullish(),
  counters: ResearchCountersSchema,
  limits: ResearchLimitsSchema,
  mode: z.enum(RESEARCH_MODES).nullish(),
  /** What the run searches with: the user's web search connector, or the model provider's own search. */
  searchSource: z.object({ kind: z.enum(["mcp", "native"]), name: z.string().min(1).max(80) }).nullish(),
  exhaustedBy: z.enum(RESEARCH_EXHAUSTED_BY).nullish(),
  progress: z.number().min(0).max(1),
});

export const ResearchReportPayloadSchema = z.object({
  researchId: z.string().min(1).max(64),
  documentPath: z.string().min(1).max(400),
  title: z.string().max(120),
  gist: z.string().max(400).nullish(),
  sourceCount: z.number().int().min(0),
  citedCount: z.number().int().min(0),
  /** The cited sources' ids, in order of first citation in the report (the Sources tab numbers them by it). */
  citedIds: z.array(z.string().regex(/^[0-9a-f]{6,8}$/)).max(200).nullish(),
  openQuestions: z.array(z.string().max(400)).max(10).nullish(),
  status: z.enum(["done", "partial", "stopped"]),
  exhaustedBy: z.enum(RESEARCH_EXHAUSTED_BY).nullish(),
});

// ------------------------------------------------------
// Live page card
// ------------------------------------------------------
// camelCase like the other cards. `folder` is the page's slug, a file's `path`
// its place in the page's tree; a kind this app does not know reads as "other".
const PAGE_FILE_KINDS = [
  "page",
  "style",
  "script",
  "image",
  "video",
  "audio",
  "sheet",
  "document",
  "other",
] as const;

const PageFileSchema = z.object({
  path: z.string().min(1).max(1024),
  size: z.number().min(0),
  kind: z.enum(PAGE_FILE_KINDS).catch("other"),
});

export const PageStartedPayloadSchema = z.object({
  // A slug: it is part of paths, and read as one.
  folder: z.string().regex(/^[\w-]{1,200}$/),
  title: z.string().max(300),
});

export const PageReadyPayloadSchema = PageStartedPayloadSchema.extend({
  versionId: z.string().regex(LIVE_PAGE_VERSION_ID),
  version: z.number().int().min(1),
  files: z.array(PageFileSchema).max(1000),
  inputs: z.array(PageFileSchema).max(1000).nullish(),
  totalBytes: z.number().min(0),
});

export const ToolDraftPayloadSchema = z.object({
  toolCallId: z.string().min(1).max(200),
  tool: z.enum(["start_async_task", "render_chart"]),
  // The arguments' JSON so far, whole each time and cut anywhere.
  text: z.string().max(20_000),
  done: z.boolean().nullish(),
});

export const BridgeRunExpiredPayloadSchema = z.object({
  reason: z.string().max(40),
  seconds: z.number().min(0).nullish(),
});
