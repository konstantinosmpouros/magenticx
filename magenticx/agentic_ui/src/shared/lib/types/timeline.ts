// ------------------------------------------------------
// Run timeline — derived client-side from the raw AG-UI event log.
// The same reducer (lib/timeline.ts) folds live WS frames incrementally and
// replays persisted message.rawEvents on hydration, so live and hydrated
// views cannot drift. Never persisted anywhere.
// ------------------------------------------------------
// `PlanSnapshot` comes from shared/lib/schemas (the zod-only leaf), NOT from
// features/inference/agui — shared/ must not import from features/. The schema
// lives there so this type stays derived from the wire contract; agui re-exports
// it so the AG-UI consumers still have one import site.
import type { AsyncTaskStatus, CitationSource, ContextPart, PlanSnapshot, ToolResultImage } from "../schemas";
import type { LivePageVersion } from "./livePages";

export type { ToolResultImage } from "../schemas";

type ToolExecutionState =
  "input-streaming" | "input-available" | "output-available" | "output-error";

export type TimelineThought = {
  kind: "thought";
  id: string;
  text: string;
  /** From the end of the step before it (else the block's start) to its last piece. */
  startedAt?: number;
  endedAt?: number;
};

// One action's resolved outcome inside a batched HITL interrupt. Index-aligned
// to the interrupt's action_requests order.
export type TimelineHitlActionOutcome = {
  status: "approved" | "rejected";
  reason?: string | null;
};

/**
 * One clarifying question of an `ask_user` interrupt (the agent asks before it
 * goes on). `options` are suggested answers — empty for an open question —
 * and `multiple` lets the user pick more than one.
 */
export type AskUserQuestion = {
  id: string;
  question: string;
  options: string[];
  multiple: boolean;
  /** The agent cannot go on without the answer (what to research at all): it cannot be skipped. */
  required: boolean;
};

/**
 * The user's answer to one question, as the resume sends it and the bridge's
 * BRIDGE_HITL_RESOLVED echoes it: the options picked and anything written in
 * their own words (either may be empty — no preference).
 */
export type AskUserAnswer = {
  id: string;
  selected: string[];
  text: string;
};

export type TimelineHitlApproval = {
  kind: "hitl";
  id: string;
  threadId: string;
  content: unknown;
  status: "pending" | "approved" | "rejected";
  reason?: string | null;
  subagentId?: string;
  // Which action_request this binding represents, when the interrupt gated
  // multiple tool calls in one turn (per-tool approval chips). Undefined for
  // a single-action interrupt.
  actionIndex?: number;
  // Per-action resolved outcomes (set on BRIDGE_HITL_RESOLVED for a batch);
  // index-aligned to action_requests. Drives per-tool chip status.
  decisions?: TimelineHitlActionOutcome[];
  // Refused actions whose own step came afterwards and tells it: a sub-agent
  // that was not started gets its step only then. By place in the request.
  toldByStep?: number[];
  // An `ask_user` interrupt: the questions put to the user, and once resolved
  // what they answered ("approved" = answered, "rejected" = skipped, no answers).
  questions?: AskUserQuestion[];
  answers?: AskUserAnswer[];
};

export type TimelineToolExecution = {
  kind: "tool";
  id: string;
  name: string;
  argsText: string;
  result?: string;
  resultTruncated?: boolean;
  /** Thumbnails of the images the tool returned beside its text (an MCP
   *  server's chart or screenshot): shown as chips under the result. */
  resultImages?: ToolResultImage[];
  state: ToolExecutionState;
  approval?: TimelineHitlApproval;
  startedAt?: number;
  endedAt?: number;
  /** The pages this call's result named (plan 42): shown as cards in place of
   *  the result, whose text is never sent to the browser. */
  sources?: CitationSource[];
  /** What a running command printed so far (TOOL_OUTPUT_DELTA, live only):
   *  consecutive pieces of one stream merged, oldest dropped past a cap. The
   *  call's result replaces it. */
  liveOutput?: TimelineLiveOutput[];
};

/** One run of a running command's output from one stream. */
export type TimelineLiveOutput = { stream: "stdout" | "stderr"; text: string };

/**
 * A sub-agent handing part of its task to a sub-agent of its own: where, in
 * the delegating sub-agent's steps, its `task` call happened. The service
 * turns that call into TASK_SUBAGENT (never a tool step), so this is the only
 * mark of the moment; the agent map's transcript places the child right after
 * it and shows it as a row that opens the child. Never a tool: tool counts and
 * tool lists skip it.
 */
export type TimelineDelegation = {
  kind: "delegation";
  id: string;
  /** The child's `task` call id — its sub-agent block's fold key. */
  taskId: string;
  /** The child's type (`fact-checker`) and what it was asked. */
  type?: string;
  description?: string;
};

export type ThinkingBlockItem =
  TimelineThought | TimelineToolExecution | TimelineHitlApproval | TimelineDelegation;

export type ThinkingBlock = {
  kind: "thinking";
  id: string;
  items: ThinkingBlockItem[];
  startedAt?: number;
  endedAt?: number;
};

export type ContentBlock = {
  kind: "content";
  id: string;
  text: string;
};

/**
 * Where a sub-agent is in its work, folded from the run's events:
 *   - `pending`: the orchestrator called `task`, nothing has run yet (never
 *     spins — a rejected call stays here and is not shown once the run settles);
 *   - `running`: its events are arriving;
 *   - `awaiting_approval`: paused on a human approval (its own gated tool, or
 *     the `task` call itself before it spawned);
 *   - `done` / `failed`: SUBAGENT_COMPLETED arrived (the orchestrator got its
 *     `task` result), or the run ended while it was running — `failed` and
 *     `cancelled` follow the run's terminal status and stay distinct.
 *
 * Three more are only ever set on an async task's card (plan 41), whose status
 * comes from the task itself, never from a run:
 *   - `waiting_children`: its own run ended, its sub-agents are still working;
 *   - `waiting_parent`: it asked the agent that started it and waits for the reply;
 *   - `stopping`: the user pressed Stop and the cancel has not landed yet.
 */
export type SubagentRunStatus =
  | "pending"
  | "running"
  | "awaiting_approval"
  | "waiting_children"
  | "waiting_parent"
  | "stopping"
  | "done"
  | "failed"
  | "cancelled";

export type SubagentBlock = {
  kind: "subagent";
  id: string;
  taskId: string;
  type?: string;
  label?: string;
  description?: string;
  prompt?: string;
  namespace?: string;
  /**
   * The fold key of the sub-agent that delegated to this one, when a sub-agent
   * spawned it (its `task` call arrived inside the parent's stream). Absent for
   * the orchestrator's own sub-agents.
   */
  parentTaskId?: string;
  /**
   * True once the sub-agent has actually been spawned — i.e. we have received at
   * least one SUBAGENT_EVENT for it.
   *
   * A block is created by TASK_SUBAGENT, which the agents service emits when the
   * orchestrator *calls* the `task` tool — before the HITL gate. If that call is
   * rejected the sub-agent never runs and no SUBAGENT_EVENT ever arrives, so the
   * block stays unspawned. The panel lists spawned blocks only: an unspawned one
   * is a refused tool call, not a sub-agent.
   */
  spawned?: boolean;
  /** Absent on blocks folded before statuses existed: read as pending/running. */
  status?: SubagentRunStatus;
  /** Set when the run's terminal status (not SUBAGENT_COMPLETED) ended it. */
  endedByRun?: boolean;
  /**
   * An async task's card (plan 41), built from the conversation's task tree by
   * an adapter — never folded from a run. Its `status` is the task's own:
   * `finalizeTimeline` never ends it and `subagentRunStatus` reads it as is,
   * because the task outlives the run it appears next to.
   */
  asyncTask?: boolean;
  /** Epoch ms: first event from inside the sub-agent / its completion. */
  startedAt?: number;
  endedAt?: number;
  blocks: (ThinkingBlock | ContentBlock)[];
};

// A deliverable the agent designated via present_artifact, folded into the
// timeline at the log position the PRESENT_ARTIFACT event fired — so it renders
// inline between the thinking/content blocks around it. Carries display
// metadata only; the downloadable bytes live on the message's matching
// generated attachment (reconciled by filename), persisted at run finalize.
export type ArtifactBlock = {
  kind: "artifact";
  id: string;
  artifactId: string;
  path: string;
  filename: string;
  title?: string;
  summary?: string;
  mime?: string;
};

// A chart the agent drew via render_chart, folded into the timeline at the log
// position the RENDER_CHART event fired — same interleaving discipline as an
// artifact card, so "text -> chart -> text" renders in the order the agent
// produced it. Unlike an artifact this block IS the chart: there are no bytes
// behind it, so it needs no attachment and survives reload purely by being
// replayed from the run's raw_events.
//
// Colors are deliberately absent. ChartCard assigns them from the theme
// palette (--chart-1..5) by series index, so the same chart is readable in
// light and dark mode and no agent can pin a failing contrast.
type ChartType =
  "bar" | "line" | "area" | "pie" | "radar" | "radial" | "scatter" | "composed";

export type ChartSeries = {
  key: string;
  label: string;
  // Composed charts only: how this series draws itself, and which y-axis it is
  // measured against. Absent on every other type, where chartType decides.
  type?: "bar" | "line" | "area";
  axis?: "left" | "right";
};

export type ChartBlock = {
  kind: "chart";
  id: string;
  /** The draft it took the place of, live: the same place on the screen. */
  draftId?: string;
  chartId: string;
  chartType: ChartType;
  title: string;
  subtitle?: string;
  // A category label for every type except "scatter", where it names a numeric
  // field — the one place the two data shapes differ.
  xKey: string;
  series: ChartSeries[];
  // Each row holds xKey plus one numeric field per series key. A null measure
  // is a genuine gap (the agent had no value), never a zero.
  data: Record<string, string | number | null>[];
  // Presentation modifiers, already reconciled against chartType by the agents
  // service — an inapplicable flag arrives false, so the renderer can trust it.
  stacked?: boolean;
  horizontal?: boolean;
  showValues?: boolean;
};

// The main agent compacted its context mid-answer (plan 34): "running" from the
// summary call's first tokens, "done" once the call it ran in front of replied.
// Token figures are the provider's prompt after, plus the summarizer's
// estimate of what it took out.
export type CompactionBlock = {
  kind: "compaction";
  id: string;
  status: "running" | "done";
  tokensBefore?: number;
  tokensAfter?: number;
  freed?: number;
  window?: number;
  summarizedMessages?: number;
  keptMessages?: number;
};

/**
 * The run started a background task (plan 41, TASK_LAUNCHED): a reference at
 * the log position, linked to the task's node in the conversation's task tree,
 * which owns everything live about it (status, events, Stop). The block holds
 * only what the launch said, so it renders before the tree knows the task.
 */
export type TaskRefBlock = {
  kind: "task_ref";
  id: string;
  /** The draft it took the place of, live: the same place on the screen. */
  draftId?: string;
  taskId: string;
  name: string;
  description?: string;
  /** "update": the run sent a follow-up to an existing task (continued or clarified it). */
  action?: "start" | "update";
};

/**
 * A background task's result arrived inside this (busy) run instead of waking
 * the orchestrator with a run of its own (plan 41, TASK_SETTLED_INLINE): the
 * "Received report from Researcher" row, persisted with the run's events.
 */
export type TaskSettledBlock = {
  kind: "task_settled";
  id: string;
  taskId: string;
  name: string;
  status: AsyncTaskStatus;
  /** The report, when it succeeded and wrote one. */
  text?: string;
};

/**
 * In a background task's own timeline (its drill-down): the message that made
 * it go on after it had finished (TASK_INPUT), where the run it started begins.
 */
export type TaskInputBlock = {
  kind: "task_input";
  id: string;
  text: string;
};

/**
 * A message another agent wrote to this one (TASK_MESSAGE, plan 56), where this
 * run read it: from one of its sub-agents, or — in a background task's own
 * timeline — from the agent that started it. `taskId` / `name` are the
 * sub-agent's of the pair, whichever of the two wrote.
 */
export type AgentMessageBlock = {
  kind: "agent_message";
  id: string;
  messageId: string;
  taskId: string;
  name: string;
  sender: "parent" | "subagent";
  text: string;
};

/**
 * A tool step about another agent drawn as a row of the conversation instead
 * of inside a thinking block: a message sent (`message_agent`) or a look into
 * a sub-agent's work (`check_subagent`). Made when an answer is drawn
 * (`withAgentTalk`), never by the fold.
 */
export type AgentTalkBlock = {
  kind: "agent_talk";
  id: string;
  tool: TimelineToolExecution;
};

/**
 * A conversation the agent started (`start_conversation`), nested under this
 * one. It goes on after the answer ends, so its row stays in view with where it
 * stands. Made when an answer is drawn (`withAgentTalk`), never by the fold.
 */
export type StartedConversationBlock = {
  kind: "started_conversation";
  id: string;
  tool: TimelineToolExecution;
};

/**
 * A schedule the agent creates or changes, drawn as its card from the moment
 * the call is being written. Made when an answer is drawn (`withAgentTalk`),
 * never by the fold.
 */
export type ScheduleBlock = {
  kind: "schedule";
  id: string;
  tool: TimelineToolExecution;
};

/**
 * A message the user sent while the run worked, which the run read at its next
 * step (SSE plan phase 5, USER_INTERJECTION) — drawn where the agent read it,
 * so the answer around it makes sense. Persisted with the run's events.
 */
export type UserInterjectionBlock = {
  kind: "user_interjection";
  id: string;
  text: string;
};

/** Where a workflow build is (plan 50 §3.8.5, `WORKFLOW_BUILD.stage`). */
export type WorkflowBuildStage = "asking" | "planning" | "building" | "checking" | "approving" | "done" | "failed";

/**
 * What a step works with, as far as its kind has such a thing and it is known:
 * when it starts (one of three), its tool (the full name, as the agent calls it),
 * its model, the host it reads. Absent in answers from before 2027.
 */
export type WorkflowStepUses = {
  cron?: string;
  everySeconds?: number;
  runAt?: string;
  tool?: string;
  model?: string;
  host?: string;
};

/** The draft's shape as the build card draws it: kinds, what they use, and links; no config. */
export type WorkflowBuildGraph = {
  nodes: { id: string; kind: string; label?: string; uses?: WorkflowStepUses }[];
  edges: { source: string; target: string; branch?: string }[];
};

/** One line of the build's activity log, with the stage it was written in. */
export type WorkflowBuildLogLine = { ts: number; text: string; stage: WorkflowBuildStage };

/** A strict-validation issue left on the draft (the builder's issues pill reads the same). */
type WorkflowDraftIssue = {
  nodeId?: string;
  path?: string;
  message: string;
  severity: "error" | "warning";
};

/** How the agent's own test of one step is going, or went. */
export type WorkflowStepTestStatus = "running" | "passed" | "failed";

/**
 * What became of a finished build: its one approval is asked, given (saved, and
 * live unless it `needs` something) or refused (nothing saved); `not_asked`:
 * the answer ended before the workflow was whole, and nothing was saved.
 */
export type WorkflowBuildApproval = "waiting" | "approved" | "declined" | "not_asked";

/** What the build made (`WORKFLOW_DRAFT`). */
export type WorkflowBuildDraft = {
  workflowId: string;
  name: string;
  steps: number;
  issues: WorkflowDraftIssue[];
  assumptions: string[];
  summary: string;
  /** `stopped`: a hard limit ended the build; the draft is kept as it was. */
  status: "done" | "finished_with_issues" | "stopped";
  /** A workflow the user already saved, changed by this build. */
  existing?: boolean;
  /**
   * These four come together. All absent: an answer from before the one
   * approval, whose draft was left for the user to review, save or discard.
   */
  approval?: WorkflowBuildApproval;
  /** It runs now as it was approved. */
  live?: boolean;
  /** When its schedule runs next (ISO, UTC); null without one. */
  nextRun?: string | null;
  /** What only the user can give before it can go live, one sentence each. */
  needs?: string[];
};

/**
 * One workflow build in an answer (plan 50 §3.8): ONE card, not a stream of
 * turns. Opened at the first `WORKFLOW_BUILD` of its `buildId` and updated in
 * place by the rest — the last stage and progress, every log line in order,
 * the last graph seen — then given its draft by `WORKFLOW_DRAFT`, when the
 * card becomes the draft tile. Replayed from the answer's raw events.
 */
export type WorkflowBuildBlock = {
  kind: "workflow_build";
  id: string;
  buildId: string;
  workflowId?: string;
  stage: WorkflowBuildStage;
  progress: number;
  log: WorkflowBuildLogLine[];
  graph: WorkflowBuildGraph | null;
  draft: WorkflowBuildDraft | null;
  /** The build changes a workflow the user already saved (`WORKFLOW_BUILD.existing`). */
  existing?: boolean;
  /** The steps the agent tested on their own, by id, each with its newest test. */
  tests?: Record<string, WorkflowStepTestStatus>;
};

/** Where a Deep research run is (plan 06, `RESEARCH_PROGRESS.stage`). */
export type ResearchStage =
  | "searching"
  | "reading"
  | "writing"
  | "done"
  | "failed";
export type ResearchLogKind = "plan" | "search" | "read" | "note" | "write" | "budget" | "error";
/** Research (the standard budget) or Deep research (the larger one): set by the run's command. */
export type ResearchMode = "research" | "deep";
/** Where a research's searches run: the user's web search MCP server, or the model provider's own search. */
export type ResearchSearchSource = { kind: "mcp" | "native"; name: string };
/** Which budget ended the gathering (the report is then `partial`). */
export type ResearchExhaustedBy = "sources" | "tool_calls" | "time" | "tokens";

/** One line of the research's activity log. */
type ResearchLogLine = { ts: number; text: string; kind: ResearchLogKind };

/** One question of the research plan and how far it got. */
type ResearchPlanQuestion = { id: string; text: string; status: "pending" | "active" | "done" | "skipped" };

/** The plan as last sent (an event without one leaves it unchanged), with the user's note on it. */
type ResearchPlan = { questions: ResearchPlanQuestion[]; note: string | null };

/** What the research spent so far, and its budget (set by the session from the depth). */
type ResearchCounters = { sources: number; toolCalls: number; elapsedS: number; outputTokens: number };
type ResearchLimits = { sources: number; toolCalls: number; seconds: number; outputTokens: number };

/** The research's outcome (`RESEARCH_REPORT`): the tile. */
export type ResearchReport = {
  documentPath: string;
  title: string;
  gist: string;
  sourceCount: number;
  citedCount: number;
  /** The cited sources' ids in order of first citation in the report: "[1]" is the first. */
  citedIds: string[];
  openQuestions: string[];
  /** `partial`: a budget ended the gathering; `stopped`: a hard limit ended the run (the draft is kept). */
  status: "done" | "partial" | "stopped";
  exhaustedBy: ResearchExhaustedBy | null;
};

/**
 * One Deep research run in an answer (plan 06 §5): ONE card. It exists only
 * from the research's start (the plan started): the conversation before it
 * sends no card event. Opened at the first `RESEARCH_PROGRESS` and updated in
 * place by the rest — the last stage, progress, counters and plan, every log
 * line in order (the newest 200) — then given its report by
 * `RESEARCH_REPORT`, when the card becomes the report tile. Replayed from the
 * answer's raw events.
 */
export type ResearchBlock = {
  kind: "research";
  id: string;
  researchId: string;
  stage: ResearchStage;
  documentPath: string | null;
  title: string | null;
  progress: number;
  log: ResearchLogLine[];
  plan: ResearchPlan | null;
  counters: ResearchCounters | null;
  limits: ResearchLimits | null;
  /** The run's mode, from its command (null until the first event names it). */
  mode: ResearchMode | null;
  /** What the run searches with (`RESEARCH_PROGRESS.searchSource`): an MCP server, or the provider's own search. */
  searchSource: ResearchSearchSource | null;
  exhaustedBy: ResearchExhaustedBy | null;
  report: ResearchReport | null;
};

/**
 * One version of a live page in an answer: ONE card, opened at `PAGE_STARTED`
 * and given its version by `PAGE_READY` of the same folder. The same folder
 * presented again is a new card. The card's steps are the answer's own tool
 * calls between the two events, so the block keeps where they begin and end:
 * how many calls its thinking blocks held at each (calls are only ever added).
 */
export type LivePageBlock = {
  kind: "live_page";
  id: string;
  folder: string;
  title: string;
  /** The answer's own tool calls before the page was started. */
  toolsBefore: number;
  /** Those by the time it was ready; null while it is built. */
  toolsUntil: number | null;
  ready: LivePageVersion | null;
};

/**
 * The chat's draft tile: `updating` while a follow-up changes the draft,
 * `discarded` once the user discarded it, `gone` when the server no longer
 * has it (swept after 30 days unsaved).
 */
/** `saved`: the user saved it in the builder; it is one of their workflows now. */
export type WorkflowDraftTileState = "ready" | "saved" | "updating" | "discarded" | "gone";

export type TimelineBlock =
  | ThinkingBlock
  | ContentBlock
  | SubagentBlock
  | ArtifactBlock
  | ChartBlock
  | CompactionBlock
  | TaskRefBlock
  | TaskSettledBlock
  | TaskInputBlock
  | AgentMessageBlock
  | AgentTalkBlock
  | StartedConversationBlock
  | ScheduleBlock
  | UserInterjectionBlock
  | WorkflowBuildBlock
  | ResearchBlock
  | LivePageBlock;

/**
 * A call the agent is writing whose result is a card of its own (a sub-agent it
 * starts, a chart), so there is no tool step to fill in (`TOOL_DRAFT`, live
 * only). Never a block: it stands after all of them, where its card will come,
 * and is gone with a reload. `text`: the arguments' JSON so far.
 */
export type ToolDraft = {
  toolCallId: string;
  tool: "start_async_task" | "render_chart";
  text: string;
  /** Written to its end: its card comes next, or never. */
  done: boolean;
};

export type TimelineTerminalStatus = "completed" | "cancelled" | "failed";

// Internal reducer bookkeeping. Carried on the timeline so the fold can
// resume incrementally across WS frames; rendering code must not read it.
// Approved HITL tools re-execute under a fresh toolCallId on resume; this
// marks the stalled item the next matching TOOL_CALL_START must merge into.
export type PendingToolRetool = { block: number; item: number; name: string };

export type TimelineFoldIndexes = {
  openThinkingIndex: number | null;
  openContentIndex: number | null;
  subagentIndexByKey: Record<string, number>;
  taskIdRemap: Record<string, string>;
  namespaceToKey: Record<string, string>;
  toolPaths: Record<string, { block: number; item: number }>;
  pendingRetool: PendingToolRetool | null;
  blockCounter: number;
  itemCounter: number;
  subFolds: Record<string, SubagentFoldIndexes>;
  /**
   * `task` calls a sub-agent made, by task id: who called and what it asked.
   * Optional so folds built before nested sub-agents were tracked still type.
   */
  nestedTasks?: Record<string, { parentKey: string; type?: string; description?: string }>;
  /**
   * A thought is streaming: THINKING_TEXT_MESSAGE_START seen, END not yet. Its
   * CONTENT pieces grow one thought item (at `item` of thinking block `block`,
   * null until the first piece) instead of each adding a step. Optional so
   * folds made before thoughts streamed still type.
   */
  openThought?: { block: number; item: number | null } | null;
};

export type SubagentFoldIndexes = {
  openThinkingIndex: number | null;
  openContentIndex: number | null;
  toolPaths: Record<string, { block: number; item: number }>;
  pendingRetool: PendingToolRetool | null;
};

export type { ContextPart, ContextPartName } from "../schemas";

/**
 * The context of the main agent's latest model call — everything the model
 * received: instructions, tool definitions, skills, memory, sub-agents and the
 * conversation, as the provider counted it — against that model's window. What
 * the composer's context gauge shows. Sub-agents run separate contexts and
 * never set it.
 *
 * `breakdown` splits `tokens` into parts; `agent` names the agent that sent
 * the call, since each agent brings its own instructions and tools.
 */
export type RunContextUsage = {
  model?: string;
  tokens: number;
  agent?: string;
  window?: number;
  percent?: number;
  compactionPercent?: number;
  breakdown?: ContextPart[];
};

/**
 * The whole conversation's spend, for the composer's context card: every
 * finished answer in the conversation — including ones a retry or an edit has
 * since replaced — summed, and how many of them are off the visible branch.
 */
export type ConversationStats = {
  answers: number;
  replaced: number;
  modelCalls: number;
  toolCalls: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  /**
   * Model time summed over the answers that recorded it, and the model calls
   * of those same answers — their ratio is the average latency per call.
   * Answers from before usage metrics have no time, so their calls are left
   * out of the divisor rather than dragging the average down.
   */
  modelMs: number;
  timedCalls: number;
};

/**
 * What the composer's context ring can do about compaction (plan 34): compact
 * now on click, or why not. `compactingMessageId` is the answer a compaction is
 * running after, so the chat can show its "Compacting…" divider there.
 */
export type ContextCompactionControl = {
  status: "idle" | "compacting";
  /** Why a click would do nothing right now; null when it can compact. */
  disabledReason: string | null;
  compactingMessageId: string | null;
  compact: () => void;
};

/**
 * When one plan step started and finished, read off the plan snapshots' own
 * times (features/inference/planTiming). `undefined`: not reached yet; `null`:
 * it happened, but no snapshot says when — shown as no time, never a guess.
 */
export type PlanStepTiming = {
  startedAt?: number | null;
  endedAt?: number | null;
};

/**
 * When the run sat waiting on the user, read off its own event log
 * (features/inference/runTiming): an approval or an `ask_user` answer, which is
 * not work. A wait runs from the interrupt that raised it to the
 * BRIDGE_HITL_RESOLVED marker (or the resumed leg's RUN_STARTED) that ends it.
 * The chat's "Worked for …" rows leave it out.
 */
export type RunTiming = {
  /** Epoch ms of the latest stamped event (its `timestampEnd` when merged). */
  lastAt: number | null;
  /** The waits on the user that have ended, in order. */
  waits: readonly { from: number; to: number }[];
  /** When the wait now open began; null while the run is not waiting. */
  waitingSince: number | null;
};

export type RunTimeline = {
  blocks: TimelineBlock[];
  /** What is being written now that is not in `blocks` yet, in the order it began. */
  drafts?: readonly ToolDraft[];
  /** Latest main-agent context occupancy; absent until a call reports one. */
  context?: RunContextUsage | null;
  plan: PlanSnapshot | null;
  /** One entry per `plan.items` step, in the same order; absent before a plan. */
  planTimings?: PlanStepTiming[];
  interrupts: TimelineHitlApproval[];
  /**
   * Every source a search tool returned in this run (plan 42 `SOURCES` events,
   * the sub-agents' included), by source id. Absent until the first arrives.
   */
  sources?: Record<string, CitationSource>;
  subagentCount: number;
  terminal: boolean;
  terminalStatus?: TimelineTerminalStatus;
  /** When the run waited on the user, from its events; absent on hand-built timelines. */
  timing?: RunTiming;
  /**
   * The bridge cancelled the run because a question to the user waited past its
   * command's limit (`BRIDGE_RUN_EXPIRED`): the seconds it waited. The answer says so.
   */
  pauseExpiredAfter?: number;
  lastSeq: number;
  fold: TimelineFoldIndexes;
};

/**
 * View model for one sub-agent panel, produced by `subagentBlockToItem` in the
 * timeline reducer and rendered by `SubagentContainer`.
 *
 * In `shared` because it sits on the boundary between the two: it was declared
 * on the chat component, which made `features/inference` (the run engine) import
 * a presentational module from `features/chat` — the sharpest of the layering
 * inversions, since it pointed from the engine at the UI.
 */
export type SubagentInterrupt = {
  threadId: string;
  content: unknown;
};

export type SubagentTool = {
  id: string;
  name: string;
  status?: "running" | "completed" | "error";
  args?: string;
  result?: string;
};

export type SubagentItem = {
  id: string;
  label?: string;
  type?: string;
  /** What a working async task does now: its latest action in words, or that it writes. */
  doing?: { text: string; writing: boolean };
  /**
   * How long an async task has been working (live) or worked (settled),
   * already worded. A blocking sub-agent's card computes its own duration from
   * `startedAt`/`endedAt` once settled instead.
   */
  elapsedLabel?: string;
  description?: string;
  namespace?: string;
  prompt?: string;
  text?: string;
  tools?: SubagentTool[];
  interrupts?: SubagentInterrupt[];
  startedAt?: number;
  endedAt?: number;
};
