import {
  BEFORE_AGENT_EVENT_TYPE,
  CONTEXT_COMPACTION_EVENT_TYPE,
  ContextCompactionPayloadSchema,
  HITL_INTERRUPT_EVENT_TYPE,
  HITLInterruptPayloadSchema,
  PLAN_SNAPSHOT_EVENT_NAMES,
  PlanSnapshotSchema,
  PRESENT_ARTIFACT_EVENT_TYPE,
  PresentArtifactPayloadSchema,
  RENDER_CHART_EVENT_TYPE,
  RenderChartPayloadSchema,
  SOURCES_EVENT_NAMES,
  TOOL_OUTPUT_DELTA_EVENT_TYPE,
  SourcesPayloadSchema,
  SUBAGENT_COMPLETED_EVENT_TYPE,
  SUBAGENT_EVENT_TYPE,
  SubAgentCompletedPayloadSchema,
  SubAgentPayloadSchema,
  TASK_INPUT_EVENT_TYPE,
  TASK_MESSAGE_EVENT_TYPE,
  TASK_LAUNCHED_EVENT_TYPE,
  TASK_SETTLED_INLINE_EVENT_TYPE,
  TASK_SUBAGENT_EVENT_TYPE,
  TaskInputPayloadSchema,
  TaskMessagePayloadSchema,
  TaskLaunchedPayloadSchema,
  TaskSettledInlinePayloadSchema,
  TaskSubAgentPayloadSchema,
  TOKEN_USAGE_EVENT_TYPE,
  TokenUsagePayloadSchema,
  USER_INTERJECTION_EVENT_TYPE,
  UserInterjectionPayloadSchema,
  WORKFLOW_BUILD_EVENT_TYPE,
  WORKFLOW_DRAFT_EVENT_TYPE,
  WorkflowBuildPayloadSchema,
  WorkflowDraftPayloadSchema,
  BRIDGE_RUN_EXPIRED_EVENT_TYPE,
  BridgeRunExpiredPayloadSchema,
  RESEARCH_PROGRESS_EVENT_TYPE,
  RESEARCH_REPORT_EVENT_TYPE,
  ResearchProgressPayloadSchema,
  ResearchReportPayloadSchema,
  PAGE_READY_EVENT_TYPE,
  PAGE_STARTED_EVENT_TYPE,
  PageReadyPayloadSchema,
  PageStartedPayloadSchema,
  TOOL_DRAFT_EVENT_TYPE,
  ToolDraftPayloadSchema,
} from "./agui";
import { actionsToTell, AGENT_STARTS, askUserAnswers, askUserQuestions, hitlActionRequests, isAskUserInterrupt } from "./hitl";
import { advancePlanTimings, planSnapshotTime } from "./planTiming";
import { advanceRunTiming, createRunTiming } from "./runTiming";
import type {
  ArtifactBlock,
  ChartBlock,
  CompactionBlock,
  ContentBlock,
  PendingToolRetool,
  RunTimeline,
  SubagentBlock,
  SubagentFoldIndexes,
  SubagentRunStatus,
  AgentMessageBlock,
  TaskInputBlock,
  TaskRefBlock,
  TaskSettledBlock,
  ThinkingBlock,
  UserInterjectionBlock,
  TimelineBlock,
  TimelineFoldIndexes,
  AskUserAnswer,
  TimelineHitlActionOutcome,
  TimelineHitlApproval,
  TimelineTerminalStatus,
  TimelineThought,
  TimelineToolExecution,
  WorkflowBuildBlock,
  ResearchBlock,
  LivePageBlock,
  LivePageVersion,
  ToolDraft,
} from "@/shared/lib/types";
import type { AsyncTaskStatus, CitationSource, SubagentItem } from "@/shared/lib/types";
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import { ASYNC_TASK_STATUSES, parseToolResultImages, toCitationSources, toContextBreakdown } from "@/shared/lib/schemas";

// The single fold from raw AG-UI events to the rendered timeline structure
// [Thinking, Content, Subagent, Content, …]. Used incrementally on live WS
// "events" frames and in batch when hydrating from message.rawEvents — one
// code path, so the live view and the reloaded view cannot drift.
//
// Events stamped with a monotonic `seq` by the bridge are deduped against
// `lastSeq`, which makes snapshot-then-delta subscription overlap harmless.
// Malformed events are skipped; this module never throws.

type RawEvent = Record<string, any>;

const TEXT_DELTA_TYPES = new Set(["TEXT_MESSAGE_CHUNK", "TEXT_MESSAGE_CONTENT"]);
const FULL_LOG_TYPES = new Set([
  "TEXT_MESSAGE_START",
  "TEXT_MESSAGE_CHUNK",
  "TEXT_MESSAGE_CONTENT",
  "THINKING_TEXT_MESSAGE_CONTENT",
  "TOOL_CALL_START",
]);
const BRIDGE_HITL_RESOLVED_EVENT_TYPE = "BRIDGE_HITL_RESOLVED";
// The per-token events: the run-timing walk skips its interrupt recount on them.
const STREAMED_DELTA_TYPES = new Set([
  ...TEXT_DELTA_TYPES,
  "THINKING_TEXT_MESSAGE_CONTENT",
  "TOOL_CALL_ARGS",
]);
const PLAN_EVENT_NAMES = new Set<string>(PLAN_SNAPSHOT_EVENT_NAMES);
const SOURCES_NAMES = new Set<string>(SOURCES_EVENT_NAMES);

export function createTimeline(): RunTimeline {
  return {
    blocks: [],
    plan: null,
    interrupts: [],
    subagentCount: 0,
    terminal: false,
    timing: createRunTiming(),
    lastSeq: 0,
    fold: {
      openThinkingIndex: null,
      openContentIndex: null,
      subagentIndexByKey: {},
      taskIdRemap: {},
      namespaceToKey: {},
      toolPaths: {},
      pendingRetool: null,
      blockCounter: 0,
      itemCounter: 0,
      subFolds: {},
    },
  };
}

// ------------------------------------------------------
// Copy-on-write session — one per reduce call. Blocks untouched by the
// frame keep their identity so memoized block components skip re-render.
//
// The fold's bookkeeping maps are copied lazily too (plan 45): each map, and
// each sub-agent's fold, is copied the first time the frame writes to it, not
// up front. Copying every map on every frame made a token's cost grow with
// the run (every tool call and sub-agent ever seen), while most frames are a
// text delta that writes none of them.
// ------------------------------------------------------
type Session = {
  state: RunTimeline;
  clonedBlocks: Set<number>;
  clonedSubBlocks: Map<number, Set<number>>;
  clonedFoldMaps: Set<FoldMapName>;
  clonedSubFolds: Set<string>;
};

type FoldMapName =
  "subagentIndexByKey" | "taskIdRemap" | "namespaceToKey" | "toolPaths" | "subFolds";

function openSession(state: RunTimeline): Session {
  return {
    state: {
      ...state,
      blocks: [...state.blocks],
      interrupts: [...state.interrupts],
      fold: { ...state.fold },
      // Advanced in place by every event of the frame (runTiming).
      timing: { ...(state.timing ?? createRunTiming()) },
    },
    clonedBlocks: new Set(),
    clonedSubBlocks: new Map(),
    clonedFoldMaps: new Set(),
    clonedSubFolds: new Set(),
  };
}

/** The fold map `name`, copied on its first write in this session. */
function foldMapForWrite<K extends FoldMapName>(session: Session, name: K): TimelineFoldIndexes[K] {
  const fold = session.state.fold;
  if (!session.clonedFoldMaps.has(name)) {
    fold[name] = { ...fold[name] };
    session.clonedFoldMaps.add(name);
  }
  return fold[name];
}

/** A sub-agent's fold (and its tool paths), copied on its first write in this session. */
function subFoldForWrite(session: Session, key: string): SubagentFoldIndexes | undefined {
  const current = session.state.fold.subFolds[key];
  if (!current) return undefined;
  if (!session.clonedSubFolds.has(key)) {
    foldMapForWrite(session, "subFolds")[key] = { ...current, toolPaths: { ...current.toolPaths } };
    session.clonedSubFolds.add(key);
  }
  return session.state.fold.subFolds[key];
}

function blockForWrite<T extends TimelineBlock>(session: Session, index: number): T {
  const blocks = session.state.blocks;
  if (!session.clonedBlocks.has(index)) {
    const block = blocks[index];
    if (block.kind === "thinking") {
      blocks[index] = { ...block, items: [...block.items] };
    } else if (block.kind === "subagent") {
      blocks[index] = { ...block, blocks: [...block.blocks] };
    } else {
      blocks[index] = { ...block };
    }
    session.clonedBlocks.add(index);
  }
  return blocks[index] as T;
}

function subBlockForWrite<T extends ThinkingBlock | ContentBlock>(
  session: Session,
  parentIndex: number,
  index: number,
): T {
  const parent = blockForWrite<SubagentBlock>(session, parentIndex);
  let cloned = session.clonedSubBlocks.get(parentIndex);
  if (!cloned) {
    cloned = new Set();
    session.clonedSubBlocks.set(parentIndex, cloned);
  }
  if (!cloned.has(index)) {
    const block = parent.blocks[index];
    parent.blocks[index] =
      block.kind === "thinking" ? { ...block, items: [...block.items] } : { ...block };
    cloned.add(index);
  }
  return parent.blocks[index] as T;
}

/**
 * Takes the block at `index` out. Every place the fold and this session keep
 * of a block after it moves up by one; whoever held the block itself (an open
 * thinking or content block, a tool step) must have let go of it first.
 */
function removeBlock(session: Session, index: number): void {
  const fold = session.state.fold;
  const moved = (at: number): number => (at > index ? at - 1 : at);
  session.state.blocks.splice(index, 1);
  if (fold.openThinkingIndex !== null) fold.openThinkingIndex = moved(fold.openThinkingIndex);
  if (fold.openContentIndex !== null) fold.openContentIndex = moved(fold.openContentIndex);
  if (fold.openThought) fold.openThought = { ...fold.openThought, block: moved(fold.openThought.block) };
  if (fold.pendingRetool) fold.pendingRetool = { ...fold.pendingRetool, block: moved(fold.pendingRetool.block) };
  const subagents = foldMapForWrite(session, "subagentIndexByKey");
  for (const key of Object.keys(subagents)) subagents[key] = moved(subagents[key]);
  // New path objects: the copied map still shares the old ones with the state before this frame.
  const paths = foldMapForWrite(session, "toolPaths");
  for (const [id, path] of Object.entries(paths)) paths[id] = { ...path, block: moved(path.block) };
  session.clonedBlocks = new Set([...session.clonedBlocks].filter((at) => at !== index).map(moved));
  session.clonedSubBlocks = new Map(
    [...session.clonedSubBlocks].filter(([at]) => at !== index).map(([at, cloned]) => [moved(at), cloned]),
  );
}

/**
 * Takes out the earlier cards a new one replaces, and gives the first one's id
 * for the new one to keep. A step that waited for an approval runs its message
 * again when it goes on, so its card events come a second time with the same id.
 */
function replaceEarlier(session: Session, isEarlier: (block: TimelineBlock) => boolean): string | null {
  let id: string | null = null;
  for (let at = session.state.blocks.findIndex(isEarlier); at >= 0; at = session.state.blocks.findIndex(isEarlier)) {
    id ??= session.state.blocks[at].id;
    removeBlock(session, at);
  }
  return id;
}

function nextBlockId(session: Session): string {
  session.state.fold.blockCounter += 1;
  return `b${session.state.fold.blockCounter}`;
}

function nextItemId(session: Session): string {
  session.state.fold.itemCounter += 1;
  return `i${session.state.fold.itemCounter}`;
}

function eventTimestamp(event: RawEvent): number | undefined {
  return typeof event.timestamp === "number" ? event.timestamp : undefined;
}

function eventEndTimestamp(event: RawEvent): number | undefined {
  if (typeof event.timestampEnd === "number") return event.timestampEnd;
  return eventTimestamp(event);
}

// ------------------------------------------------------
// Calls being written whose result is a card of its own
// ------------------------------------------------------
/** `TOOL_DRAFT`: what is written so far. Kept beside the blocks, so a live answer's blocks are those of a reload. */
function foldToolDraft(session: Session, event: RawEvent): void {
  const parsed = ToolDraftPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  const { toolCallId, tool, text, done } = parsed.data;
  const drafts = session.state.drafts ?? [];
  const known = drafts.find((one) => one.toolCallId === toolCallId);
  const draft: ToolDraft = { toolCallId, tool, text: text || known?.text || "", done: Boolean(done) };
  // Over before anything of it was shown: nothing to take the place of.
  if (!known && draft.done) return;
  session.state.drafts = known ? drafts.map((one) => (one === known ? draft : one)) : [...drafts, draft];
}

/**
 * Drops the drafts whose call led to nothing: every one once the answer went
 * on, waits for the user or ended (a stopped run finishes none of them), else
 * the finished ones.
 */
function dropDrafts(session: Session, which: "all" | "finished" = "all"): void {
  const drafts = session.state.drafts;
  if (!drafts?.length) return;
  if (which === "all") session.state.drafts = [];
  else if (drafts.some((one) => one.done)) session.state.drafts = drafts.filter((one) => !one.done);
}

/** A finished draft's own card is the very next event; any other one says that there will be none. */
const KEEPS_FINISHED_DRAFTS = new Set<unknown>([
  TOOL_DRAFT_EVENT_TYPE,
  TASK_LAUNCHED_EVENT_TYPE,
  RENDER_CHART_EVENT_TYPE,
]);

/** Takes out the draft that became the card of `tool` now opening, and gives its id for the card to keep. */
function takeDraft(session: Session, tool: ToolDraft["tool"]): string | undefined {
  const drafts = session.state.drafts?.filter((one) => one.tool === tool) ?? [];
  // None is finished when that event was missed (the stream came back after a cut): the one begun first.
  const taken = drafts.find((one) => one.done) ?? drafts[0];
  if (!taken) return undefined;
  session.state.drafts = session.state.drafts?.filter((one) => one !== taken);
  return taken.toolCallId;
}

/** Whether there is anything of the answer to draw yet. */
export const timelineHasParts = (timeline: Pick<RunTimeline, "blocks" | "drafts"> | null | undefined): boolean =>
  Boolean(timeline?.blocks.length || timeline?.drafts?.length);

// ------------------------------------------------------
// Automatic compaction (plan 34)
// ------------------------------------------------------
/**
 * `started` opens a divider at the log position — closing the open blocks, as a
 * chart does, so the thinking before it and the answer after it sit on either
 * side; `done` fills in the running one (or adds a finished one, when the
 * summary call streamed nothing to announce it).
 */
function foldCompaction(
  session: Session,
  data: {
    phase: "started" | "done";
    tokens_before?: number | null;
    tokens_after?: number | null;
    freed?: number | null;
    window?: number | null;
    summarized_messages?: number | null;
    kept_messages?: number | null;
  },
  ts?: number,
): void {
  const blocks = session.state.blocks;
  let index = -1;
  for (let i = blocks.length - 1; i >= 0; i -= 1) {
    const block = blocks[i];
    if (block.kind === "compaction" && block.status === "running") {
      index = i;
      break;
    }
  }
  if (data.phase === "started" && index >= 0) return;

  const details: Partial<CompactionBlock> = {
    tokensBefore: data.tokens_before ?? undefined,
    tokensAfter: data.tokens_after ?? undefined,
    freed: data.freed ?? undefined,
    window: data.window ?? undefined,
    summarizedMessages: data.summarized_messages ?? undefined,
    keptMessages: data.kept_messages ?? undefined,
  };
  if (data.phase === "done" && index >= 0) {
    Object.assign(blockForWrite<CompactionBlock>(session, index), details, { status: "done" });
    return;
  }
  closeThinking(session, ts);
  session.state.fold.openContentIndex = null;
  const block: CompactionBlock = {
    kind: "compaction",
    id: nextBlockId(session),
    status: data.phase === "started" ? "running" : "done",
    ...(data.phase === "done" ? details : {}),
  };
  blocks.push(block);
  session.clonedBlocks.add(blocks.length - 1);
}

// ------------------------------------------------------
// Top-level block lifecycle
// ------------------------------------------------------
function closeThinking(session: Session, ts?: number): void {
  const fold = session.state.fold;
  if (fold.openThinkingIndex === null) return;
  const block = blockForWrite<ThinkingBlock>(session, fold.openThinkingIndex);
  if (block.endedAt === undefined && ts !== undefined) {
    block.endedAt = ts;
  }
  fold.openThinkingIndex = null;
}

function ensureThinking(session: Session, ts?: number): ThinkingBlock {
  const fold = session.state.fold;
  if (fold.openThinkingIndex !== null) {
    return blockForWrite<ThinkingBlock>(session, fold.openThinkingIndex);
  }
  fold.openContentIndex = null;
  const block: ThinkingBlock = {
    kind: "thinking",
    id: nextBlockId(session),
    items: [],
    startedAt: ts,
  };
  session.state.blocks.push(block);
  fold.openThinkingIndex = session.state.blocks.length - 1;
  session.clonedBlocks.add(fold.openThinkingIndex);
  return block;
}

/**
 * When a new thought of this block began, for its "Thought for 6s": once the
 * step before it ended, else with the block itself. Its first piece comes only
 * after the model has thought for a while, so that one's time would be short.
 */
function thoughtStart(thinking: ThinkingBlock): number | undefined {
  const last = thinking.items.at(-1);
  if (!last) return thinking.startedAt;
  return last.kind === "thought" || last.kind === "tool" ? last.endedAt : undefined;
}

/**
 * A piece of thinking text. Inside a streaming thought (START seen, END not
 * yet) it grows that thought's one item, so the step fills in live as the
 * model writes it; otherwise — a thought sent whole — it is a step of its own.
 */
function appendThought(session: Session, event: RawEvent): void {
  const fold = session.state.fold;
  const thinking = ensureThinking(session, eventTimestamp(event));
  const blockIndex = fold.openThinkingIndex;
  const delta = String(event.delta ?? "");
  const endedAt = eventEndTimestamp(event);
  const open = fold.openThought;
  if (open && open.item !== null && open.block === blockIndex) {
    const current = thinking.items[open.item];
    if (current?.kind === "thought") {
      thinking.items[open.item] = { ...current, text: current.text + delta, endedAt: endedAt ?? current.endedAt };
      return;
    }
  }
  const thought: TimelineThought = {
    kind: "thought",
    id: nextItemId(session),
    text: delta,
    startedAt: thoughtStart(thinking) ?? eventTimestamp(event),
    endedAt,
  };
  thinking.items.push(thought);
  if (open && blockIndex !== null) {
    fold.openThought = { block: blockIndex, item: thinking.items.length - 1 };
  }
}

function ensureContent(session: Session, ts?: number): ContentBlock {
  const fold = session.state.fold;
  closeThinking(session, ts);
  if (fold.openContentIndex !== null) {
    return blockForWrite<ContentBlock>(session, fold.openContentIndex);
  }
  const block: ContentBlock = { kind: "content", id: nextBlockId(session), text: "" };
  session.state.blocks.push(block);
  fold.openContentIndex = session.state.blocks.length - 1;
  session.clonedBlocks.add(fold.openContentIndex);
  return block;
}

function pushArtifactBlock(
  session: Session,
  data: {
    artifact_id?: string | null;
    path?: string | null;
    filename?: string | null;
    title?: string | null;
    summary?: string | null;
    mime?: string | null;
  },
  ts?: number,
): void {
  const path = typeof data.path === "string" ? data.path : "";
  const filename =
    (typeof data.filename === "string" && data.filename) ||
    path.replace(/\/+$/, "").split("/").pop() ||
    "";
  if (!filename) return; // nothing renderable — skip like any malformed event
  // Interleave at the log position (same discipline as a sub-agent panel):
  // close both open blocks so any later orchestrator text starts a fresh
  // content block *below* the artifact card, giving the "text → file → text"
  // flow the agent emitted.
  const fold = session.state.fold;
  closeThinking(session, ts);
  fold.openContentIndex = null;
  const artifactId = typeof data.artifact_id === "string" ? data.artifact_id : "";
  // One file, one tile, where it was last presented.
  const earlier = replaceEarlier(
    session,
    (one) =>
      one.kind === "artifact" && ((artifactId !== "" && one.artifactId === artifactId) || (path !== "" && one.path === path)),
  );
  const block: ArtifactBlock = {
    kind: "artifact",
    id: earlier ?? nextBlockId(session),
    artifactId,
    path,
    filename,
    title: data.title || undefined,
    summary: data.summary || undefined,
    mime: data.mime || undefined,
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
}

/** A build card keeps at most this many log lines ("Open details" shows them all). */
const MAX_BUILD_LOG = 200;

/**
 * The build card of `buildId` (plan 50 §3.8.5), opened at the log position of
 * its first event exactly as a chart or an artifact is — both open blocks
 * closed, so text after it starts below it — and found again by every later
 * event of the same build, which updates it in place: one card per build.
 */
function workflowBuildBlockForWrite(session: Session, buildId: string, ts?: number): WorkflowBuildBlock {
  const index = session.state.blocks.findIndex(
    (block) => block.kind === "workflow_build" && block.buildId === buildId,
  );
  if (index >= 0) {
    const block = blockForWrite<WorkflowBuildBlock>(session, index);
    block.log = [...block.log];
    return block;
  }
  const fold = session.state.fold;
  closeThinking(session, ts);
  fold.openContentIndex = null;
  const block: WorkflowBuildBlock = {
    kind: "workflow_build",
    id: nextBlockId(session),
    buildId,
    stage: "planning",
    progress: 0,
    log: [],
    graph: null,
    draft: null,
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
  return block;
}

/** `WORKFLOW_BUILD`: the card's stage, progress, a log line and the graph when it changed. */
function foldWorkflowBuild(session: Session, event: RawEvent): void {
  const parsed = WorkflowBuildPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  const data = parsed.data;
  const block = workflowBuildBlockForWrite(session, data.buildId, eventTimestamp(event));
  // Trying a step is part of the check, and the card stays there: only steps that
  // are added or changed after it (a graph) make it a build again, not a log line.
  const checks = data.test !== undefined || (block.stage === "checking" && !data.graph);
  block.stage = data.stage === "building" && checks ? "checking" : data.stage;
  block.progress = data.progress;
  if (data.workflowId) block.workflowId = data.workflowId;
  if (data.existing) block.existing = true;
  if (data.test) block.tests = { ...block.tests, [data.test.stepId]: data.test.status };
  if (data.log) {
    block.log.push({ ts: data.log.ts, text: data.log.text, stage: data.stage });
    if (block.log.length > MAX_BUILD_LOG) block.log.splice(0, block.log.length - MAX_BUILD_LOG);
  }
  if (data.graph) {
    block.graph = {
      nodes: data.graph.nodes.map((node) => ({
        id: node.id,
        kind: node.kind,
        ...(node.label ? { label: node.label } : {}),
        ...(node.uses ? { uses: node.uses } : {}),
      })),
      edges: data.graph.edges.map((edge) => ({
        source: edge.source,
        target: edge.target,
        ...(edge.branch ? { branch: edge.branch } : {}),
      })),
    };
  }
}

/** `WORKFLOW_DRAFT`: what the build made, and what the user said to it. The newest one of a build replaces the last. */
function foldWorkflowDraft(session: Session, event: RawEvent): void {
  const parsed = WorkflowDraftPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  const data = parsed.data;
  const block = workflowBuildBlockForWrite(session, data.buildId, eventTimestamp(event));
  block.workflowId = data.workflowId;
  block.stage = data.approval === "waiting" ? "approving" : "done";
  block.progress = 1;
  block.draft = {
    workflowId: data.workflowId,
    name: data.name,
    steps: data.steps,
    issues: (data.issues ?? []).map((issue) => ({
      message: issue.message,
      severity: issue.severity ?? "error",
      ...(issue.nodeId ? { nodeId: issue.nodeId } : {}),
      ...(issue.path ? { path: issue.path } : {}),
    })),
    assumptions: data.assumptions ?? [],
    summary: data.summary ?? "",
    status: data.status,
    ...(data.existing ? { existing: true } : {}),
    ...(data.approval
      ? { approval: data.approval, live: data.live ?? false, nextRun: data.nextRun ?? null, needs: data.needs ?? [] }
      : {}),
  };
  if (data.existing) block.existing = true;
}

/** A research card keeps at most this many log lines (the details panel shows them all). */
export const MAX_RESEARCH_LOG = 200;

/**
 * The answer's research card (plan 06 §5): ONE per answer, opened at the log
 * position of its first event like a build card (both open blocks closed, so
 * text after it starts below it) and found again by every later event, which
 * updates it in place. A later event naming another research id (a follow-up
 * in the same answer) still updates the same card.
 */
function researchBlockForWrite(session: Session, researchId: string, ts?: number): ResearchBlock {
  const index = session.state.blocks.findIndex((block) => block.kind === "research");
  if (index >= 0) {
    const block = blockForWrite<ResearchBlock>(session, index);
    block.log = [...block.log];
    block.researchId = researchId;
    return block;
  }
  const fold = session.state.fold;
  closeThinking(session, ts);
  fold.openContentIndex = null;
  const block: ResearchBlock = {
    kind: "research",
    id: nextBlockId(session),
    researchId,
    stage: "searching",
    documentPath: null,
    title: null,
    progress: 0,
    log: [],
    plan: null,
    counters: null,
    limits: null,
    mode: null,
    searchSource: null,
    exhaustedBy: null,
    report: null,
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
  return block;
}

/**
 * `RESEARCH_PROGRESS`: the card's stage, progress, counters and limits; a
 * log line (kept, newest 200); the plan when it changed (absent = unchanged);
 * the title and report path once known.
 */
function foldResearchProgress(session: Session, event: RawEvent): void {
  const parsed = ResearchProgressPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  const data = parsed.data;
  const block = researchBlockForWrite(session, data.researchId, eventTimestamp(event));
  block.stage = data.stage;
  block.progress = data.progress;
  block.counters = { ...data.counters };
  block.limits = { ...data.limits };
  if (data.documentPath) block.documentPath = data.documentPath;
  if (data.title) block.title = data.title;
  if (data.mode) block.mode = data.mode;
  if (data.searchSource) block.searchSource = { kind: data.searchSource.kind, name: data.searchSource.name };
  if (data.exhaustedBy) block.exhaustedBy = data.exhaustedBy;
  if (data.log) {
    block.log.push({ ts: data.log.ts, text: data.log.text, kind: data.log.kind ?? "note" });
    if (block.log.length > MAX_RESEARCH_LOG) block.log.splice(0, block.log.length - MAX_RESEARCH_LOG);
  }
  if (data.plan) {
    block.plan = {
      questions: data.plan.questions.map((question) => ({
        id: question.id,
        text: question.text,
        status: question.status ?? "pending",
      })),
      note: data.plan.note ?? null,
    };
  }
}

/** `RESEARCH_REPORT`: the report — the card becomes its tile. Sent once. */
function foldResearchReport(session: Session, event: RawEvent): void {
  const parsed = ResearchReportPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  const data = parsed.data;
  const block = researchBlockForWrite(session, data.researchId, eventTimestamp(event));
  block.documentPath = data.documentPath;
  block.title = data.title || block.title;
  block.progress = 1;
  if (data.exhaustedBy) block.exhaustedBy = data.exhaustedBy;
  block.report = {
    documentPath: data.documentPath,
    title: data.title,
    gist: data.gist ?? "",
    sourceCount: data.sourceCount,
    citedCount: data.citedCount,
    citedIds: data.citedIds ?? [],
    openQuestions: data.openQuestions ?? [],
    status: data.status,
    exhaustedBy: data.exhaustedBy ?? null,
  };
}

/** The page of `folder` that is still being built in this answer, or -1. */
const openLivePage = (session: Session, folder: string): number =>
  session.state.blocks.findIndex((block) => block.kind === "live_page" && block.folder === folder && !block.ready);

/** How many tool calls of its own the answer has so far. */
const ownToolCalls = (session: Session): number =>
  session.state.blocks.reduce(
    (count, block) => count + (block.kind === "thinking" ? block.items.filter((item) => item.kind === "tool").length : 0),
    0,
  );

/** A page's card at the log position, both open blocks closed, so text after it starts below it. */
function pushLivePageBlock(session: Session, page: Pick<LivePageBlock, "folder" | "title">, ts?: number): number {
  const fold = session.state.fold;
  closeThinking(session, ts);
  fold.openContentIndex = null;
  const block: LivePageBlock = {
    kind: "live_page",
    id: nextBlockId(session),
    ...page,
    toolsBefore: ownToolCalls(session),
    toolsUntil: null,
    ready: null,
  };
  session.state.blocks.push(block);
  const index = session.state.blocks.length - 1;
  session.clonedBlocks.add(index);
  return index;
}

/** `PAGE_STARTED`: the card opens; started again before it is ready, only its title may change. */
function foldPageStarted(session: Session, event: RawEvent): void {
  const parsed = PageStartedPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  const { folder, title } = parsed.data;
  const index = openLivePage(session, folder);
  if (index < 0) pushLivePageBlock(session, { folder, title }, eventTimestamp(event));
  else blockForWrite<LivePageBlock>(session, index).title = title;
}

/** A `PAGE_READY` event's version, or null when it is not one. */
export function livePageVersionOf(event: RawEvent | null | undefined): LivePageVersion | null {
  if (event?.type !== "CUSTOM" || event.name !== PAGE_READY_EVENT_TYPE) return null;
  const parsed = PageReadyPayloadSchema.safeParse(event.value);
  return parsed.success ? { ...parsed.data, inputs: parsed.data.inputs ?? [] } : null;
}

/** `PAGE_READY`: the card of the folder's build becomes the page; one never announced opens ready. */
function foldPageReady(session: Session, event: RawEvent): void {
  const version = livePageVersionOf(event);
  if (!version) return;
  let index = openLivePage(session, version.folder);
  if (index < 0) index = pushLivePageBlock(session, { folder: version.folder, title: version.title }, eventTimestamp(event));
  const block = blockForWrite<LivePageBlock>(session, index);
  block.title = version.title;
  block.toolsUntil = ownToolCalls(session);
  block.ready = version;
}

/** `BRIDGE_RUN_EXPIRED`: the run waited on the user too long and was cancelled — the research card says so. */
function foldRunExpired(session: Session, event: RawEvent): void {
  const parsed = BridgeRunExpiredPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  session.state.pauseExpiredAfter = parsed.data.seconds ?? 0;
}

function pushChartBlock(
  session: Session,
  data: {
    chart_id: string;
    type: ChartBlock["chartType"];
    title: string;
    subtitle?: string | null;
    x_key: string;
    series: {
      key: string;
      label: string;
      type?: "bar" | "line" | "area" | null;
      axis?: "left" | "right" | null;
    }[];
    data: Record<string, string | number | null>[];
    stacked?: boolean | null;
    horizontal?: boolean | null;
    show_values?: boolean | null;
  },
  ts?: number,
): void {
  // Interleave at the log position, exactly as an artifact card does: close
  // both open blocks so any orchestrator text after the chart starts a fresh
  // content block below it, preserving the "text -> chart -> text" order.
  const fold = session.state.fold;
  closeThinking(session, ts);
  fold.openContentIndex = null;
  const earlier = replaceEarlier(
    session,
    (one) => one.kind === "chart" && data.chart_id !== "" && one.chartId === data.chart_id,
  );
  const draftId = takeDraft(session, "render_chart");
  const block: ChartBlock = {
    kind: "chart",
    id: earlier ?? nextBlockId(session),
    ...(draftId ? { draftId } : {}),
    chartId: data.chart_id,
    chartType: data.type,
    title: data.title,
    subtitle: data.subtitle || undefined,
    xKey: data.x_key,
    series: data.series.map((s) => ({
      key: s.key,
      label: s.label,
      ...(s.type ? { type: s.type } : {}),
      ...(s.axis ? { axis: s.axis } : {}),
    })),
    data: data.data,
    stacked: Boolean(data.stacked),
    horizontal: Boolean(data.horizontal),
    showValues: Boolean(data.show_values),
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
}

// ------------------------------------------------------
// Async sub-agent tasks (plan 41)
// ------------------------------------------------------
/**
 * The payload of a task event, whether the service sent it as a `CUSTOM`
 * event (`name` + `value`, like every other custom event) or as an event type
 * of its own with the fields beside `type` — §14.4 names the events without
 * saying which, so both are read.
 */
function taskEventPayload(event: RawEvent): unknown {
  return event.type === "CUSTOM" ? event.value : event;
}

/**
 * TASK_LAUNCHED: the reference block, at the log position (closing the open
 * blocks like an artifact card, so "text, task, text" keeps its order).
 * Once per task — a resumed run replays the step that launched it.
 */
function pushTaskRefBlock(session: Session, event: RawEvent): void {
  const parsed = TaskLaunchedPayloadSchema.safeParse(taskEventPayload(event));
  if (!parsed.success) return;
  const { task_id, name, description, action } = parsed.data;
  const exists = session.state.blocks.some(
    (block) => block.kind === "task_ref" && block.taskId === task_id,
  );
  if (exists) return;
  const draftId = action === "update" ? undefined : takeDraft(session, "start_async_task");
  const fold = session.state.fold;
  closeThinking(session, eventTimestamp(event));
  fold.openContentIndex = null;
  const block: TaskRefBlock = {
    kind: "task_ref",
    id: nextBlockId(session),
    ...(draftId ? { draftId } : {}),
    taskId: task_id,
    name: name || "sub-agent",
    ...(description ? { description } : {}),
    ...(action === "update" ? { action } : {}),
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
}

/**
 * TASK_MESSAGE: what another agent wrote, where this run read it (plan 56).
 * Once per message: a resumed run reads its conversation again.
 */
function pushAgentMessageBlock(session: Session, event: RawEvent): void {
  const parsed = TaskMessagePayloadSchema.safeParse(taskEventPayload(event));
  if (!parsed.success) return;
  const { message_id, task_id, name, sender, text } = parsed.data;
  if (session.state.blocks.some((block) => block.kind === "agent_message" && block.messageId === message_id)) return;
  closeThinking(session, eventTimestamp(event));
  session.state.fold.openContentIndex = null;
  const block: AgentMessageBlock = {
    kind: "agent_message",
    id: nextBlockId(session),
    messageId: message_id,
    taskId: task_id,
    name: name || "sub-agent",
    sender,
    text,
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
}

/** TASK_INPUT: a follow-up the task received, where its new run begins. */
function pushTaskInputBlock(session: Session, event: RawEvent): void {
  const parsed = TaskInputPayloadSchema.safeParse(taskEventPayload(event));
  if (!parsed.success) return;
  closeThinking(session, eventTimestamp(event));
  session.state.fold.openContentIndex = null;
  const block: TaskInputBlock = {
    kind: "task_input",
    id: nextBlockId(session),
    text: parsed.data.text,
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
}

/**
 * USER_INTERJECTION (steering): the user's message, where the run read it. It
 * ends whatever the run was doing before it, as a task result pulled in does.
 */
function pushUserInterjectionBlock(session: Session, event: RawEvent): void {
  const parsed = UserInterjectionPayloadSchema.safeParse(taskEventPayload(event));
  if (!parsed.success) return;
  closeThinking(session, eventTimestamp(event));
  session.state.fold.openContentIndex = null;
  const block: UserInterjectionBlock = {
    kind: "user_interjection",
    id: nextBlockId(session),
    text: parsed.data.text,
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
}

/** TASK_SETTLED_INLINE: a sub-agent's report, once each: one that went on reports again. */
function pushTaskSettledBlock(session: Session, event: RawEvent): void {
  const parsed = TaskSettledInlinePayloadSchema.safeParse(taskEventPayload(event));
  if (!parsed.success) return;
  const { task_id, name, status } = parsed.data;
  const text = parsed.data.text ?? undefined;
  const exists = session.state.blocks.some(
    (block) => block.kind === "task_settled" && block.taskId === task_id && block.text === text,
  );
  if (exists) return;
  const fold = session.state.fold;
  closeThinking(session, eventTimestamp(event));
  fold.openContentIndex = null;
  const block: TaskSettledBlock = {
    kind: "task_settled",
    id: nextBlockId(session),
    taskId: task_id,
    name: name || "sub-agent",
    status: ASYNC_TASK_STATUSES.includes(status as AsyncTaskStatus)
      ? (status as AsyncTaskStatus)
      : "success",
    ...(text ? { text } : {}),
  };
  session.state.blocks.push(block);
  session.clonedBlocks.add(session.state.blocks.length - 1);
}

// ------------------------------------------------------
// Tool execution items
// ------------------------------------------------------
function startTool(items: ThinkingBlock["items"], event: RawEvent): void {
  const toolCallId = String(event.toolCallId ?? "");
  items.push({
    kind: "tool",
    id: toolCallId || `tool-${items.length}`,
    name: String(event.toolCallName ?? toolCallId ?? "tool"),
    argsText: "",
    state: "input-streaming",
    startedAt: eventTimestamp(event),
  });
}

/**
 * A call's first TOOL_CALL_ARGS delta as the args JSON. The deltas of a call
 * concatenate into its arguments' own JSON (streamed fragments, or the whole
 * args at once); runs stored before arguments streamed sent one delta
 * `{"name": <tool>, "args": {…}}` instead, which is unwrapped here so
 * `argsText` always holds the bare arguments. Only that exact shape (two keys,
 * the call's own name) counts: a tool whose arguments merely contain `name`
 * keeps them as they are.
 */
function legacyArgsDelta(delta: string, toolName: string): string {
  if (!delta.trimStart().startsWith("{")) return delta;
  let parsed: unknown;
  try {
    parsed = JSON.parse(delta);
  } catch {
    return delta; // a streamed fragment: not JSON on its own
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return delta;
  const record = parsed as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== 2 || record.name !== toolName || !("args" in record)) return delta;
  const args = record.args;
  if (typeof args === "string") return args;
  return JSON.stringify(args && typeof args === "object" ? args : {});
}

function updateToolAt(
  block: ThinkingBlock,
  itemIndex: number,
  update: (tool: TimelineToolExecution) => TimelineToolExecution,
): void {
  const current = block.items[itemIndex];
  if (!current || current.kind !== "tool") return;
  block.items[itemIndex] = update(current);
}

function applyToolEvent(
  // Retained for signature symmetry with the sibling applyXEvent handlers; the
  // underscore marks it as intentionally unread.
  _session: Session,
  event: RawEvent,
  paths: Record<string, { block: number; item: number }>,
  getBlock: (index: number) => ThinkingBlock,
  ensureBlock: (ts?: number) => ThinkingBlock,
  blockIndexOf: () => number | null,
  takeRetool: () => PendingToolRetool | null,
): void {
  const type = event.type;
  const toolCallId = String(event.toolCallId ?? "");
  if (type === "TOOL_CALL_START") {
    // A HITL pause+resume re-emits the SAME toolCallId (deepagents 0.6.10
    // preserves it across the interrupt), and a fresh per-resume normalizer
    // re-sends START/ARGS because its dedup state reset. Fold the repeat back
    // into the item we already track for this id instead of duplicating the
    // step — args re-stream, the result lands on it. Consume any pending retool
    // marker so it can't later mis-merge an unrelated same-named call.
    const existing = toolCallId ? paths[toolCallId] : undefined;
    if (existing) {
      takeRetool();
      updateToolAt(getBlock(existing.block), existing.item, (tool) => ({
        ...tool,
        argsText: "",
        state: "input-streaming",
        startedAt: eventTimestamp(event),
      }));
      return;
    }
    // An approved HITL tool re-executes as a fresh tool call on resume —
    // fold it back into the stalled step so params, approval, and result
    // read as one execution. The marker is single-shot: any other tool call
    // arriving first consumes it, so it can never merge a later unrelated
    // call of the same name.
    const retool = takeRetool();
    if (retool && retool.name === String(event.toolCallName ?? "")) {
      updateToolAt(getBlock(retool.block), retool.item, (tool) => ({
        ...tool,
        argsText: "",
        state: "input-streaming",
        startedAt: eventTimestamp(event),
      }));
      if (toolCallId) {
        paths[toolCallId] = { block: retool.block, item: retool.item };
      }
      return;
    }
    const block = ensureBlock(eventTimestamp(event));
    startTool(block.items, event);
    giveRefusalToStep(block);
    const blockIndex = blockIndexOf();
    if (blockIndex !== null && toolCallId) {
      paths[toolCallId] = { block: blockIndex, item: block.items.length - 1 };
    }
    return;
  }
  const path = toolCallId ? paths[toolCallId] : undefined;
  if (!path) return;
  const block = getBlock(path.block);
  if (type === "TOOL_CALL_ARGS") {
    const delta = String(event.delta ?? "");
    updateToolAt(block, path.item, (tool) => ({
      ...tool,
      argsText: tool.argsText ? tool.argsText + delta : legacyArgsDelta(delta, tool.name),
    }));
  } else if (type === "TOOL_CALL_END") {
    updateToolAt(block, path.item, (tool) =>
      tool.state === "input-streaming" ? { ...tool, state: "input-available" } : tool,
    );
  } else if (type === "TOOL_CALL_RESULT") {
    const chunk = String(event.content ?? "");
    // An MCP tool's images ride beside its text as thumbnails (`images`).
    const images = parseToolResultImages(event.images);
    updateToolAt(block, path.item, (tool) => ({
      ...tool,
      // The result replaces what the command printed while it ran.
      liveOutput: undefined,
      state: event.error ? "output-error" : "output-available",
      result: tool.result ? `${tool.result}\n\n${chunk}` : chunk,
      resultTruncated: Boolean(event.truncated) || tool.resultTruncated,
      ...(images.length ? { resultImages: [...(tool.resultImages ?? []), ...images] } : {}),
      endedAt: eventEndTimestamp(event),
    }));
  }
}

/**
 * The start of a sub-agent has a step only when it did not start, and that step
 * comes after the user's answer: the approval had nothing to ride on and keeps a
 * record of its own. The refusal moves to the step just added, so it is told
 * once, as any other refused tool's is.
 */
function giveRefusalToStep(block: ThinkingBlock): void {
  const last = block.items.length - 1;
  const step = block.items[last];
  if (step.kind !== "tool" || !AGENT_STARTS.has(step.name)) return;
  for (let i = 0; i < last; i += 1) {
    const record = block.items[i];
    if (record.kind !== "hitl" || record.questions || record.status === "pending") continue;
    const requests = hitlActionRequests(record.content);
    const place = actionsToTell(record).find((index) => requests[index].toolName === step.name);
    if (place === undefined) continue;
    block.items[i] = { ...record, toldByStep: [...(record.toldByStep ?? []), place] };
    const reason = record.decisions?.[place]?.reason ?? record.reason ?? null;
    block.items[last] = { ...step, approval: { ...record, actionIndex: place, status: "rejected", reason } };
    return;
  }
}

// ------------------------------------------------------
// HITL interrupts
// ------------------------------------------------------
function pushInterrupt(
  session: Session,
  raw: RawEvent,
  subagentId?: string,
): TimelineHitlApproval | null {
  const parsed = HITLInterruptPayloadSchema.safeParse(raw);
  if (!parsed.success) return null;
  const value = parsed.data;
  const wrapped = value.interrupt as Record<string, any> | undefined;
  const wrappedId = wrapped && typeof wrapped === "object" ? wrapped.id : undefined;
  const interruptId = String(wrappedId ?? `hitl-${nextItemId(session)}`);
  if (session.state.interrupts.some((item) => item.id === interruptId)) {
    return null;
  }
  const approval: TimelineHitlApproval = {
    kind: "hitl",
    id: interruptId,
    threadId: String(value.thread_id ?? interruptId),
    content: wrapped,
    status: "pending",
    subagentId,
  };
  // The agent's clarifying questions: the item carries them, so the record of
  // what was asked (and later answered) needs nothing else.
  if (isAskUserInterrupt(wrapped)) approval.questions = askUserQuestions(wrapped);
  session.state.interrupts.push(approval);
  return approval;
}

// Attaches a freshly raised interrupt to the tool step(s) it gates. A batched
// interrupt carries multiple action_requests (the orchestrator gated several
// tool calls in one turn); each action is bound to its own resultless tool step
// — name-matched in action order, tagged with `actionIndex` — so every gated
// tool carries its own approval chip and can resolve independently. The step
// then owns the approval lifecycle (no separate chip item). Returns false when
// nothing stalled is found (e.g. a free-form interrupt), letting the caller
// fall back to a chip item.
function bindInterruptToTool(block: ThinkingBlock, approval: TimelineHitlApproval): boolean {
  // `ask_user` gates no tool call (and has no tool step of its own): with no
  // action names to match it would otherwise latch onto whatever tool is
  // still running.
  if (approval.questions) return false;
  const requests = hitlActionRequests(approval.content);
  const actions = requests.length ? requests : [{ toolName: undefined }];

  // Bindable steps: resultless, not-yet-approval-bound tool items, in forward
  // (call) order — which matches action_requests order.
  const candidates: number[] = [];
  for (let i = 0; i < block.items.length; i += 1) {
    const item = block.items[i];
    if (item.kind !== "tool") continue;
    if (item.state === "output-available" || item.state === "output-error") continue;
    if (item.approval) continue;
    candidates.push(i);
  }
  if (!candidates.length) return false;

  const used = new Set<number>();
  let boundAny = false;
  actions.forEach((action, actionIndex) => {
    let pick = candidates.find(
      (ci) =>
        !used.has(ci) &&
        (!action.toolName || (block.items[ci] as TimelineToolExecution).name === action.toolName),
    );
    if (pick === undefined) pick = candidates.find((ci) => !used.has(ci));
    if (pick === undefined) return;
    used.add(pick);
    const item = block.items[pick] as TimelineToolExecution;
    block.items[pick] = { ...item, approval: { ...approval, actionIndex } };
    boundAny = true;
  });
  return boundAny;
}

function resolveInterrupt(
  session: Session,
  interruptId: string | null,
  decision: string | undefined,
  reason: string | null | undefined,
  decisions?: TimelineHitlActionOutcome[],
  answers?: AskUserAnswer[],
): void {
  const interrupts = session.state.interrupts;
  const targetId = interruptId ?? interrupts.find((item) => item.status === "pending")?.id ?? null;
  if (!targetId) return;
  // "expired": the bridge's marker for an approval the agent no longer had
  // pending — the decision was not applied, so it reads as not run (with the
  // marker's reason), never as approved.
  const status: TimelineHitlApproval["status"] =
    decision === "reject" || decision === "expired" ? "rejected" : "approved";

  // For a batched interrupt, each bound tool resolves to ITS action's outcome
  // (decisions[actionIndex]); single-action / legacy interrupts use the overall
  // status+reason.
  const outcomeFor = (approval: TimelineHitlApproval): TimelineHitlActionOutcome => {
    const idx = approval.actionIndex;
    if (decisions && typeof idx === "number" && decisions[idx]) return decisions[idx];
    return { status, reason: reason ?? null };
  };

  const index = interrupts.findIndex((item) => item.id === targetId);
  if (index >= 0) {
    interrupts[index] = {
      ...interrupts[index],
      status,
      reason: reason ?? null,
      decisions,
      ...(answers ? { answers } : {}),
    };
  }

  const resolveInBlock = (
    block: ThinkingBlock,
    write: () => ThinkingBlock,
    recordRetool: (item: number, name: string) => void,
  ): void => {
    block.items.forEach((item, itemIndex) => {
      if (item.kind === "hitl" && item.id === targetId) {
        write().items[itemIndex] = {
          ...item,
          status,
          reason: reason ?? null,
          ...(decisions ? { decisions } : {}),
          ...(answers ? { answers } : {}),
        };
      } else if (item.kind === "tool" && item.approval?.id === targetId) {
        const outcome = outcomeFor(item.approval);
        write().items[itemIndex] = {
          ...item,
          approval: { ...item.approval, status: outcome.status, reason: outcome.reason ?? null },
        };
        // Only an APPROVED tool re-executes on resume — arm the retool fold for
        // it. A rejected tool keeps its rejection and never re-runs.
        if (outcome.status === "approved") recordRetool(itemIndex, item.name);
      }
    });
  };

  session.state.blocks.forEach((block, blockIndex) => {
    if (block.kind === "thinking") {
      resolveInBlock(
        block,
        () => blockForWrite<ThinkingBlock>(session, blockIndex),
        (item, name) => {
          session.state.fold.pendingRetool = { block: blockIndex, item, name };
        },
      );
    } else if (block.kind === "subagent") {
      const subKey = Object.entries(session.state.fold.subagentIndexByKey).find(
        ([, value]) => value === blockIndex,
      )?.[0];
      block.blocks.forEach((sub, subIndex) => {
        if (sub.kind !== "thinking") return;
        resolveInBlock(
          sub,
          () => subBlockForWrite<ThinkingBlock>(session, blockIndex, subIndex),
          (item, name) => {
            const subFold = subKey ? subFoldForWrite(session, subKey) : undefined;
            if (subFold) subFold.pendingRetool = { block: subIndex, item, name };
          },
        );
      });
    }
  });
  settleAwaitingSubagents(session);
}

// ------------------------------------------------------
// Subagents
// ------------------------------------------------------
export function toTitleCase(value?: string): string | undefined {
  if (!value) return undefined;
  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function parseRawSseEvent(raw: string): RawEvent | null {
  let text = String(raw ?? "").trim();
  if (!text) return null;
  if (
    (text.startsWith("'") && text.endsWith("'")) ||
    (text.startsWith('"') && text.endsWith('"'))
  ) {
    text = text.slice(1, -1);
  }
  const dataIndex = text.indexOf("data:");
  if (dataIndex === -1) return null;
  const payloadText = text.slice(dataIndex + 5).trim();
  const jsonStart = payloadText.indexOf("{");
  const jsonEnd = payloadText.lastIndexOf("}");
  if (jsonStart === -1 || jsonEnd === -1 || jsonEnd < jsonStart) return null;
  const candidate = payloadText.slice(jsonStart, jsonEnd + 1);
  const attempts = [
    candidate,
    candidate.replace(/\\"/g, '"'),
    candidate.replace(/\\"/g, '"').replace(/\\\\n/g, "\\n"),
    candidate.replace(/\\"/g, '"').replace(/\\'/g, "'"),
    candidate.replace(/\\"/g, '"').replace(/\\\\n/g, "\\n").replace(/\\'/g, "'"),
  ];
  for (const attempt of attempts) {
    try {
      return JSON.parse(attempt) as RawEvent;
    } catch {
      continue;
    }
  }
  return null;
}

/**
 * The valid sources of a `SOURCES` event's value (plan 42); [] for anything
 * else. Shared by the reducer and `collectRunSources`, so a live run and a
 * replayed log read the event the same way.
 */
function sourcesOf(value: unknown): CitationSource[] {
  const parsed = SourcesPayloadSchema.safeParse(value);
  return parsed.success ? toCitationSources(parsed.data.sources) : [];
}

/**
 * Fold a `SOURCES` event into the run's sources. One flat map per run, like the
 * interrupts: a source a sub-agent found is citable by the orchestrator, so its
 * event (arriving wrapped in `SUBAGENT_EVENT`) lands here as well. Copy-on-write
 * — the map is replaced, never mutated, so a memo keyed on it sees the change.
 */
function foldSources(session: Session, value: unknown): void {
  const found = sourcesOf(value);
  if (!found.length) return;
  const next = { ...(session.state.sources ?? {}) };
  for (const source of found) next[source.id] = source;
  session.state.sources = next;
}

/**
 * Give a tool step the pages its result named (a `SOURCES` event, plan 42).
 * The step shows them as cards; the result's text never reaches the browser.
 */
/** The most live output a step keeps (oldest dropped first): what the agents
 *  service sends is already capped near this, so it only bounds a long run. */
const LIVE_OUTPUT_MAX_CHARS = 200_000;

/**
 * A running command's output piece (TOOL_OUTPUT_DELTA) onto its step's
 * `liveOutput`: the same stream as the last piece extends it, the other one
 * starts a new run. A step that already has its result ignores it.
 */
function appendToolOutput(
  value: unknown,
  paths: Record<string, { block: number; item: number }>,
  getBlock: (index: number) => ThinkingBlock,
): void {
  const piece = (value ?? {}) as Record<string, unknown>;
  const callId = typeof piece.toolCallId === "string" ? piece.toolCallId : "";
  const stream = piece.stream === "stderr" ? "stderr" : piece.stream === "stdout" ? "stdout" : null;
  const text = typeof piece.text === "string" ? piece.text : "";
  const path = callId ? paths[callId] : undefined;
  if (!path || !stream || !text) return;
  updateToolAt(getBlock(path.block), path.item, (tool) => {
    if (tool.state === "output-available" || tool.state === "output-error") return tool;
    const runs = [...(tool.liveOutput ?? [])];
    const last = runs[runs.length - 1];
    if (last && last.stream === stream) runs[runs.length - 1] = { stream, text: last.text + text };
    else runs.push({ stream, text });
    let total = runs.reduce((sum, run) => sum + run.text.length, 0);
    while (total > LIVE_OUTPUT_MAX_CHARS && runs.length) {
      const over = total - LIVE_OUTPUT_MAX_CHARS;
      if (runs[0].text.length <= over) {
        total -= runs[0].text.length;
        runs.shift();
      } else {
        runs[0] = { ...runs[0], text: runs[0].text.slice(over) };
        total -= over;
      }
    }
    return { ...tool, liveOutput: runs };
  });
}

function attachToolSources(
  value: unknown,
  paths: Record<string, { block: number; item: number }>,
  getBlock: (index: number) => ThinkingBlock,
): void {
  const parsed = SourcesPayloadSchema.safeParse(value);
  const callId = parsed.success ? parsed.data.tool_call_id : null;
  const path = callId ? paths[callId] : undefined;
  if (!path) return;
  const found = sourcesOf(value);
  if (!found.length) return;
  updateToolAt(getBlock(path.block), path.item, (tool) => ({ ...tool, sources: found }));
}

function ensureSubagentBlock(
  session: Session,
  key: string,
  ts?: number,
): { block: SubagentBlock; index: number } {
  const fold = session.state.fold;
  const existing = fold.subagentIndexByKey[key];
  if (existing !== undefined) {
    return { block: blockForWrite<SubagentBlock>(session, existing), index: existing };
  }
  // A subagent panel interleaves at its position in the log: close both open
  // blocks so any later orchestrator output starts fresh below the panel.
  closeThinking(session, ts);
  fold.openContentIndex = null;
  const block: SubagentBlock = {
    kind: "subagent",
    id: nextBlockId(session),
    taskId: key,
    status: "pending",
    blocks: [],
  };
  session.state.blocks.push(block);
  const index = session.state.blocks.length - 1;
  foldMapForWrite(session, "subagentIndexByKey")[key] = index;
  foldMapForWrite(session, "subFolds")[key] = {
    openThinkingIndex: null,
    openContentIndex: null,
    toolPaths: {},
    pendingRetool: null,
  };
  // A new object, owned by this session: no copy needed before writing to it.
  session.clonedSubFolds.add(key);
  // Deliberately does NOT bump subagentCount: a block starts unspawned, and the
  // count tracks sub-agents that actually ran. See markSubagentSpawned.
  session.clonedBlocks.add(index);
  return { block, index };
}

/**
 * Record that a sub-agent actually started, and keep `subagentCount` in step.
 *
 * `subagentCount` drives the action-bar badge and whether the panel opens at
 * all, so it counts spawned sub-agents only. Counting blocks instead meant a
 * `task` call the user REJECTED still showed up as a delegated task — it opened
 * a block via TASK_SUBAGENT (emitted at tool-call time, before the HITL gate)
 * and then sat there forever with no response and no tool activity.
 */
function markSubagentSpawned(
  session: Session,
  key: string,
  block: SubagentBlock,
  ts?: number,
): void {
  // Events from inside it: it is working — unless it is parked on its own
  // approval (an event can still trail the interrupt) or already returned.
  if (
    block.status === undefined ||
    block.status === "pending" ||
    (block.status === "awaiting_approval" && !hasPendingSubagentInterrupt(session, key))
  ) {
    block.status = "running";
  }
  if (block.startedAt === undefined && ts !== undefined) block.startedAt = ts;
  if (block.spawned) return;
  block.spawned = true;
  let count = 0;
  for (const candidate of session.state.blocks) {
    if (candidate.kind === "subagent" && candidate.spawned) count += 1;
  }
  session.state.subagentCount = count;
}

const SUBAGENT_SETTLED = new Set<SubagentRunStatus>(["done", "failed", "cancelled"]);

function isSubagentSettled(block: SubagentBlock): boolean {
  return block.status !== undefined && SUBAGENT_SETTLED.has(block.status);
}

function hasPendingSubagentInterrupt(session: Session, key: string): boolean {
  return session.state.interrupts.some(
    (item) => item.status === "pending" && item.subagentId === key,
  );
}

/** The fold key of the sub-agent block at `index` (the reverse of subagentIndexByKey). */
function subagentKeyAt(session: Session, index: number): string | undefined {
  return Object.entries(session.state.fold.subagentIndexByKey).find(
    ([, value]) => value === index,
  )?.[0];
}

/**
 * After an approval resolves: a sub-agent that was waiting on it goes back to
 * running (spawned) or to pending (a `task` call approved but not started yet;
 * a rejected one stays pending and is never shown once the run settles).
 */
function settleAwaitingSubagents(session: Session): void {
  const topLevelPending = session.state.interrupts.some(
    (item) => item.status === "pending" && !item.subagentId,
  );
  session.state.blocks.forEach((block, index) => {
    if (block.kind !== "subagent" || block.status !== "awaiting_approval") return;
    if (block.spawned) {
      const key = subagentKeyAt(session, index);
      if (key && hasPendingSubagentInterrupt(session, key)) return;
      blockForWrite<SubagentBlock>(session, index).status = "running";
    } else if (!topLevelPending) {
      blockForWrite<SubagentBlock>(session, index).status = "pending";
    }
  });
}

/**
 * The block a SUBAGENT_COMPLETED refers to. The event carries the `task`
 * tool-call id, while SUBAGENT_EVENT routes by LangGraph namespace (plus the
 * taskIdRemap aliasing): normally both land on the TASK_SUBAGENT block, but when
 * the service could not bind a namespace to its call (a resume that lost the
 * binding) the sub-agent's events opened a second, namespace-keyed block and
 * the call-id block stayed unspawned. Prefer the call-id block when it really
 * ran; otherwise the block the event's namespace was routed to.
 */
function resolveCompletedSubagent(
  session: Session,
  taskId: string,
  namespace: string[] | null | undefined,
): { index: number; aliasIndex?: number } | null {
  const fold = session.state.fold;
  const remapped = fold.taskIdRemap[taskId];
  const byId =
    fold.subagentIndexByKey[taskId] ??
    (remapped !== undefined ? fold.subagentIndexByKey[remapped] : undefined);
  const nsKey = namespace?.length ? fold.namespaceToKey[namespace.join(" / ")] : undefined;
  const byNamespace = nsKey !== undefined ? fold.subagentIndexByKey[nsKey] : undefined;
  const spawned = (index: number) =>
    Boolean((session.state.blocks[index] as SubagentBlock).spawned);
  if (byId !== undefined && spawned(byId)) return { index: byId };
  if (byNamespace !== undefined) {
    return byId !== undefined && byId !== byNamespace
      ? { index: byNamespace, aliasIndex: byId }
      : { index: byNamespace };
  }
  return byId !== undefined ? { index: byId } : null;
}

function applySubagentCompleted(session: Session, event: RawEvent): void {
  const parsed = SubAgentCompletedPayloadSchema.safeParse(event.value);
  if (!parsed.success) return;
  const { task_id, status, namespace, started_at, ended_at } = parsed.data;
  const target = resolveCompletedSubagent(session, task_id, namespace);
  if (!target) return;
  const block = blockForWrite<SubagentBlock>(session, target.index);
  block.status = status === "error" ? "failed" : "done";
  block.endedByRun = undefined;
  block.endedAt = ended_at ?? eventTimestamp(event) ?? block.endedAt;
  if (block.startedAt === undefined && typeof started_at === "number") {
    block.startedAt = started_at;
  }
  if (target.aliasIndex !== undefined) {
    // The orphaned call-id block: give its task metadata to the block that
    // really ran, and settle it (it is unspawned, so it is never shown).
    const alias = blockForWrite<SubagentBlock>(session, target.aliasIndex);
    block.type = block.type || alias.type;
    block.label = alias.label || block.label;
    block.description = block.description || alias.description;
    alias.status = block.status;
  }
}

function subEnsureThinking(
  session: Session,
  parentIndex: number,
  subFold: SubagentFoldIndexes,
  ts?: number,
): ThinkingBlock {
  const parent = blockForWrite<SubagentBlock>(session, parentIndex);
  if (subFold.openThinkingIndex !== null) {
    return subBlockForWrite<ThinkingBlock>(session, parentIndex, subFold.openThinkingIndex);
  }
  subFold.openContentIndex = null;
  const block: ThinkingBlock = {
    kind: "thinking",
    id: nextBlockId(session),
    items: [],
    startedAt: ts,
  };
  parent.blocks.push(block);
  subFold.openThinkingIndex = parent.blocks.length - 1;
  let cloned = session.clonedSubBlocks.get(parentIndex);
  if (!cloned) {
    cloned = new Set();
    session.clonedSubBlocks.set(parentIndex, cloned);
  }
  cloned.add(subFold.openThinkingIndex);
  return block;
}

function subEnsureContent(
  session: Session,
  parentIndex: number,
  subFold: SubagentFoldIndexes,
  ts?: number,
): ContentBlock {
  const parent = blockForWrite<SubagentBlock>(session, parentIndex);
  if (subFold.openThinkingIndex !== null) {
    const thinking = subBlockForWrite<ThinkingBlock>(
      session,
      parentIndex,
      subFold.openThinkingIndex,
    );
    if (thinking.endedAt === undefined && ts !== undefined) thinking.endedAt = ts;
    subFold.openThinkingIndex = null;
  }
  if (subFold.openContentIndex !== null) {
    return subBlockForWrite<ContentBlock>(session, parentIndex, subFold.openContentIndex);
  }
  const block: ContentBlock = { kind: "content", id: nextBlockId(session), text: "" };
  parent.blocks.push(block);
  subFold.openContentIndex = parent.blocks.length - 1;
  let cloned = session.clonedSubBlocks.get(parentIndex);
  if (!cloned) {
    cloned = new Set();
    session.clonedSubBlocks.set(parentIndex, cloned);
  }
  cloned.add(subFold.openContentIndex);
  return block;
}

/** Sub-agent mirror of `closeThinking` — closes the open thinking block of one
 *  sub-agent panel and stamps its end time. */
function subCloseThinking(
  session: Session,
  parentIndex: number,
  subFold: SubagentFoldIndexes,
  ts?: number,
): void {
  if (subFold.openThinkingIndex === null) return;
  const block = subBlockForWrite<ThinkingBlock>(session, parentIndex, subFold.openThinkingIndex);
  if (block.endedAt === undefined && ts !== undefined) {
    block.endedAt = ts;
  }
  subFold.openThinkingIndex = null;
}

/**
 * Give a nested sub-agent's block what its parent's `task` call said: its type,
 * its task and the parent it works for (the agent map's link; the namespace
 * path carries the same link when the call was not seen).
 */
function applyNestedTask(block: SubagentBlock, fold: TimelineFoldIndexes, key: string): void {
  const nested = fold.nestedTasks?.[key];
  if (!nested) return;
  block.parentTaskId = block.parentTaskId || nested.parentKey;
  block.type = block.type || nested.type;
  block.label = block.label || toTitleCase(nested.type);
  block.description = block.description || nested.description;
}

/**
 * Fold one event that happened *inside* a sub-agent.
 *
 * This mirrors `applyEvent`, differing only in where it writes (a sub-agent
 * panel's blocks instead of the top-level list). The two tables had silently
 * drifted: `THINKING_START`, `THINKING_END`, `TEXT_MESSAGE_START` and
 * `BRIDGE_HITL_RESOLVED` were handled only at top level, so a sub-agent's
 * thinking block never opened or closed on its own events and — worse — an
 * approval resolved inside a sub-agent never flipped to resolved.
 *
 * The remaining asymmetry is deliberate, not drift:
 *   - `RAW_SSE_EVENT` is sub-only: nested envelopes only arrive inside a
 *     sub-agent stream.
 *   - `SUBAGENT_EVENT`, `PRESENT_ARTIFACT`, `RENDER_CHART`, `TOKEN_USAGE` and
 *     the cards' events (`WORKFLOW_*`, `RESEARCH_*`, `PAGE_*`)
 *     are orchestrator-only: they describe the run as a whole, and the
 *     orchestrator is the only emitter (usage is accounted per run).
 *   - `TASK_SUBAGENT` differs on purpose: a sub-agent that delegates in turn
 *     calls `task` inside its own stream. That nested sub-agent's events still
 *     arrive as top-level `SUBAGENT_EVENT`s (one envelope, its namespace one
 *     level deeper), so they open a block of their own; here the call only
 *     records what it was asked and by whom, for that block to pick up.
 *   - `SUBAGENT_COMPLETED` is the same case: the nested `task` call's result is
 *     a message of the delegating sub-agent's graph, so its completion arrives
 *     inside that sub-agent's envelope. It settles the nested block (its own
 *     block, by call id or namespace), never a step of the envelope's owner.
 *   - `TASK_LAUNCHED` / `TASK_SETTLED_INLINE` (plan 41) are top-level only: an
 *     async task's events never arrive wrapped — each task streams on its own
 *     socket and is folded there as a top-level run of its own.
 *   - `TOOL_DRAFT` the same: a task writes in its own stream, and a blocking
 *     sub-agent's card has no place for a card being written.
 *   - `USER_INTERJECTION` (steering) is top-level only too: only the run the
 *     user talks to reads their messages.
 * Add a new event type to BOTH unless it falls into one of those groups.
 */
function applySubagentInnerEvent(session: Session, key: string, inner: RawEvent): void {
  const fold = session.state.fold;
  const parentIndex = fold.subagentIndexByKey[key];
  const subFold = parentIndex === undefined ? undefined : subFoldForWrite(session, key);
  if (parentIndex === undefined || !subFold) return;
  const type = inner.type;

  if (type === "RAW_SSE_EVENT") {
    const parsed = parseRawSseEvent(String(inner.raw_sse ?? ""));
    if (parsed) applySubagentInnerEvent(session, key, parsed);
    return;
  }

  if (type === "THINKING_START") {
    subEnsureThinking(session, parentIndex, subFold, eventTimestamp(inner));
    return;
  }

  if (type === "THINKING_END") {
    subCloseThinking(session, parentIndex, subFold, eventEndTimestamp(inner));
    return;
  }

  if (type === "TEXT_MESSAGE_START") {
    subCloseThinking(session, parentIndex, subFold, eventTimestamp(inner));
    return;
  }

  if (type === "CUSTOM" && inner.name === BRIDGE_HITL_RESOLVED_EVENT_TYPE) {
    // Interrupts live in one flat list on the run regardless of which scope
    // raised them, so resolution is scope-agnostic — the sub-agent path simply
    // never called it, leaving an approved sub-agent action stuck as pending.
    const value = (inner.value ?? {}) as Record<string, any>;
    const interruptId = value.interrupt_id != null ? String(value.interrupt_id) : null;
    const rawDecisions = Array.isArray(value.decisions) ? value.decisions : null;
    const decisions: TimelineHitlActionOutcome[] | undefined = rawDecisions
      ? rawDecisions.map((d: Record<string, any>) => ({
          status: d?.decision === "reject" ? "rejected" : "approved",
          reason: d?.reason ?? null,
        }))
      : undefined;
    resolveInterrupt(
      session,
      interruptId,
      value.decision,
      value.reason ?? null,
      decisions,
      askUserAnswers(value.answers),
    );
    return;
  }

  if (type === "CUSTOM" && inner.name === TOOL_OUTPUT_DELTA_EVENT_TYPE) {
    appendToolOutput(inner.value, subFold.toolPaths, (index) =>
      subBlockForWrite<ThinkingBlock>(session, parentIndex, index),
    );
    return;
  }

  if (type === "CUSTOM" && SOURCES_NAMES.has(String(inner.name))) {
    foldSources(session, inner.value);
    attachToolSources(inner.value, subFold.toolPaths, (index) =>
      subBlockForWrite<ThinkingBlock>(session, parentIndex, index),
    );
    return;
  }

  if (type === "CUSTOM" && inner.name === TASK_SUBAGENT_EVENT_TYPE) {
    const parsed = TaskSubAgentPayloadSchema.safeParse(inner.value);
    if (!parsed.success) return;
    fold.nestedTasks = {
      ...fold.nestedTasks,
      [parsed.data.task_id]: {
        parentKey: key,
        type: parsed.data.subagent_type,
        description: parsed.data.description,
      },
    };
    const nestedIndex = fold.subagentIndexByKey[parsed.data.task_id];
    if (nestedIndex !== undefined) {
      applyNestedTask(
        blockForWrite<SubagentBlock>(session, nestedIndex),
        fold,
        parsed.data.task_id,
      );
    }
    // Mark the moment in the delegating sub-agent's own steps — once: a resume
    // replays the step that made the call.
    const parent = session.state.blocks[parentIndex] as SubagentBlock;
    const marked = parent.blocks.some(
      (nested) =>
        nested.kind === "thinking" &&
        nested.items.some(
          (item) => item.kind === "delegation" && item.taskId === parsed.data.task_id,
        ),
    );
    if (!marked) {
      subEnsureThinking(session, parentIndex, subFold, eventTimestamp(inner)).items.push({
        kind: "delegation",
        id: nextItemId(session),
        taskId: parsed.data.task_id,
        type: parsed.data.subagent_type,
        description: parsed.data.description,
      });
    }
    return;
  }

  if (type === "CUSTOM" && inner.name === SUBAGENT_COMPLETED_EVENT_TYPE) {
    applySubagentCompleted(session, inner);
    return;
  }

  if (type === "CUSTOM" && inner.name === BEFORE_AGENT_EVENT_TYPE) {
    const prompt = String(inner.value?.message ?? "");
    if (prompt) {
      const block = blockForWrite<SubagentBlock>(session, parentIndex);
      block.prompt = block.prompt || prompt;
      block.description = block.description || prompt;
    }
    return;
  }

  if (type === "CUSTOM" && inner.name === HITL_INTERRUPT_EVENT_TYPE) {
    const approval = pushInterrupt(session, inner.value, key);
    const owner = blockForWrite<SubagentBlock>(session, parentIndex);
    if (approval && !isSubagentSettled(owner)) owner.status = "awaiting_approval";
    // A pending approval never opens a thinking block of its own — the
    // input-bar takeover is the approval surface. It binds onto the stalled
    // tool step in the sub-agent's open block; a chip item is the fallback
    // for interrupts that don't gate a tool call.
    if (approval?.questions) {
      // Not expected (ask_user is the main agent's), but kept like the
      // orchestrator's: the record of the questions needs a block to live in.
      subEnsureThinking(session, parentIndex, subFold, eventTimestamp(inner)).items.push(approval);
    } else if (approval && subFold.openThinkingIndex !== null) {
      const thinking = subBlockForWrite<ThinkingBlock>(
        session,
        parentIndex,
        subFold.openThinkingIndex,
      );
      if (!bindInterruptToTool(thinking, approval)) {
        thinking.items.push(approval);
      }
    }
    return;
  }

  if (type === "THINKING_TEXT_MESSAGE_CONTENT") {
    const thinking = subEnsureThinking(session, parentIndex, subFold, eventTimestamp(inner));
    const thought: TimelineThought = {
      kind: "thought",
      id: nextItemId(session),
      text: String(inner.delta ?? ""),
      startedAt: thoughtStart(thinking) ?? eventTimestamp(inner),
      endedAt: eventEndTimestamp(inner),
    };
    thinking.items.push(thought);
    return;
  }

  if (TEXT_DELTA_TYPES.has(type)) {
    const content = subEnsureContent(session, parentIndex, subFold, eventTimestamp(inner));
    content.text += String(inner.delta ?? "");
    return;
  }

  if (type === "TEXT_MESSAGE_END") {
    subFold.openContentIndex = null;
    return;
  }

  if (
    type === "TOOL_CALL_START" ||
    type === "TOOL_CALL_ARGS" ||
    type === "TOOL_CALL_END" ||
    type === "TOOL_CALL_RESULT"
  ) {
    applyToolEvent(
      session,
      inner,
      subFold.toolPaths,
      (index) => subBlockForWrite<ThinkingBlock>(session, parentIndex, index),
      (ts) => subEnsureThinking(session, parentIndex, subFold, ts),
      () => subFold.openThinkingIndex,
      () => {
        const retool = subFold.pendingRetool;
        subFold.pendingRetool = null;
        return retool;
      },
    );
  }
}

// ------------------------------------------------------
// Event dispatch
// ------------------------------------------------------
function applyEvent(session: Session, event: RawEvent): void {
  const type = event.type;
  if (typeof type !== "string") return;
  if (!KEEPS_FINISHED_DRAFTS.has(type === "CUSTOM" ? event.name : type)) dropDrafts(session, "finished");

  if (type === TASK_LAUNCHED_EVENT_TYPE) {
    pushTaskRefBlock(session, event);
    return;
  }
  if (type === TASK_SETTLED_INLINE_EVENT_TYPE) {
    pushTaskSettledBlock(session, event);
    return;
  }
  if (type === TASK_INPUT_EVENT_TYPE) {
    pushTaskInputBlock(session, event);
    return;
  }
  if (type === TASK_MESSAGE_EVENT_TYPE) {
    pushAgentMessageBlock(session, event);
    return;
  }
  if (type === USER_INTERJECTION_EVENT_TYPE) {
    pushUserInterjectionBlock(session, event);
    return;
  }

  if (type === "CUSTOM") {
    const name = event.name;
    if (typeof name !== "string") return;

    if (name === TASK_LAUNCHED_EVENT_TYPE) {
      pushTaskRefBlock(session, event);
      return;
    }
    if (name === TASK_SETTLED_INLINE_EVENT_TYPE) {
      pushTaskSettledBlock(session, event);
      return;
    }
    if (name === TASK_INPUT_EVENT_TYPE) {
      pushTaskInputBlock(session, event);
      return;
    }
    if (name === TASK_MESSAGE_EVENT_TYPE) {
      pushAgentMessageBlock(session, event);
      return;
    }
    if (name === USER_INTERJECTION_EVENT_TYPE) {
      pushUserInterjectionBlock(session, event);
      return;
    }

    if (name === TOOL_DRAFT_EVENT_TYPE) {
      foldToolDraft(session, event);
      return;
    }

    if (name === TOOL_OUTPUT_DELTA_EVENT_TYPE) {
      appendToolOutput(event.value, foldMapForWrite(session, "toolPaths"), (index) =>
        blockForWrite<ThinkingBlock>(session, index),
      );
      return;
    }

    if (SOURCES_NAMES.has(name)) {
      foldSources(session, event.value);
      attachToolSources(event.value, foldMapForWrite(session, "toolPaths"), (index) =>
        blockForWrite<ThinkingBlock>(session, index),
      );
      return;
    }

    if (PLAN_EVENT_NAMES.has(name)) {
      const parsed = PlanSnapshotSchema.safeParse(event.value);
      if (parsed.success) {
        // Each step's start and finish, from the snapshots' own times (planTiming).
        session.state.planTimings = advancePlanTimings(
          session.state.plan,
          session.state.planTimings,
          parsed.data,
          planSnapshotTime(parsed.data, event),
        );
        session.state.plan = parsed.data;
      }
      return;
    }

    if (name === TOKEN_USAGE_EVENT_TYPE) {
      // Totals are persisted on the message DTO; the live timeline keeps only
      // the main agent's context on its latest call, for the context gauge.
      // (Sub-agent usage arrives wrapped and never reaches this branch.)
      const parsed = TokenUsagePayloadSchema.safeParse(event.value);
      const usage = parsed.success ? parsed.data : null;
      if (usage && typeof usage.context_tokens === "number") {
        const breakdown = toContextBreakdown(usage.context_breakdown);
        session.state.context = {
          model: usage.model ?? undefined,
          tokens: usage.context_tokens,
          window: usage.context_window ?? undefined,
          percent: usage.context_percent ?? undefined,
          compactionPercent: usage.compaction_percent ?? undefined,
          ...(breakdown ? { breakdown } : {}),
        };
      }
      return;
    }

    if (name === PRESENT_ARTIFACT_EVENT_TYPE) {
      const parsed = PresentArtifactPayloadSchema.safeParse(event.value);
      if (!parsed.success) return;
      pushArtifactBlock(session, parsed.data, eventTimestamp(event));
      return;
    }

    if (name === RENDER_CHART_EVENT_TYPE) {
      const parsed = RenderChartPayloadSchema.safeParse(event.value);
      if (!parsed.success) return;
      pushChartBlock(session, parsed.data, eventTimestamp(event));
      return;
    }

    if (name === WORKFLOW_BUILD_EVENT_TYPE) {
      foldWorkflowBuild(session, event);
      return;
    }

    if (name === WORKFLOW_DRAFT_EVENT_TYPE) {
      foldWorkflowDraft(session, event);
      return;
    }

    if (name === RESEARCH_PROGRESS_EVENT_TYPE) {
      foldResearchProgress(session, event);
      return;
    }

    if (name === RESEARCH_REPORT_EVENT_TYPE) {
      foldResearchReport(session, event);
      return;
    }

    if (name === PAGE_STARTED_EVENT_TYPE) {
      foldPageStarted(session, event);
      return;
    }

    if (name === PAGE_READY_EVENT_TYPE) {
      foldPageReady(session, event);
      return;
    }

    if (name === BRIDGE_RUN_EXPIRED_EVENT_TYPE) {
      foldRunExpired(session, event);
      return;
    }

    if (name === CONTEXT_COMPACTION_EVENT_TYPE) {
      const parsed = ContextCompactionPayloadSchema.safeParse(event.value);
      if (!parsed.success) return;
      foldCompaction(session, parsed.data, eventTimestamp(event));
      return;
    }

    if (name === TASK_SUBAGENT_EVENT_TYPE) {
      const parsed = TaskSubAgentPayloadSchema.safeParse(event.value);
      if (!parsed.success) return;
      const { block } = ensureSubagentBlock(session, parsed.data.task_id, eventTimestamp(event));
      block.type = block.type || parsed.data.subagent_type;
      block.label = block.label || toTitleCase(parsed.data.subagent_type);
      block.description = block.description || parsed.data.description;
      return;
    }

    if (name === SUBAGENT_COMPLETED_EVENT_TYPE) {
      applySubagentCompleted(session, event);
      return;
    }

    if (name === SUBAGENT_EVENT_TYPE) {
      const parsed = SubAgentPayloadSchema.safeParse(event.value);
      if (!parsed.success) return;
      const wrapper = parsed.data;
      const inner = wrapper.event as RawEvent;
      const fold = session.state.fold;
      // The LangGraph namespace is the stable identity of a subagent across the
      // whole run, including a HITL pause+resume. The wrapper.task_id is NOT
      // stable: when a subagent's own tool is gated, the resume stream comes
      // through a fresh normalizer that can't rebind and falls back to the raw
      // namespace id — which would orphan the continuation into a new block.
      // So route by namespace once it's been seen, only deriving a fresh key
      // (and aliasing the namespace to it) on the first sighting.
      const nsKey = wrapper.namespace.join(" / ");
      let key = nsKey ? fold.namespaceToKey[nsKey] : undefined;
      if (key === undefined) {
        // BEFORE_AGENT's metadata.namespace is the public id for fallback task
        // ids minted from the LangGraph namespace when tool-call binding fails.
        const beforeAgentNamespace =
          inner?.type === "CUSTOM" && inner?.name === BEFORE_AGENT_EVENT_TYPE
            ? String(inner.value?.metadata?.namespace ?? "")
            : "";
        if (beforeAgentNamespace) {
          foldMapForWrite(session, "taskIdRemap")[wrapper.task_id] = beforeAgentNamespace;
          key = beforeAgentNamespace;
        } else {
          key = fold.taskIdRemap[wrapper.task_id] || wrapper.task_id;
        }
        if (nsKey) foldMapForWrite(session, "namespaceToKey")[nsKey] = key;
      }
      const { block } = ensureSubagentBlock(session, key, eventTimestamp(event));
      // Receiving any event from inside the sub-agent is the proof it spawned —
      // an approved `task` call. A rejected one never reaches here.
      markSubagentSpawned(session, key, block, eventTimestamp(event));
      applyNestedTask(block, fold, key);
      block.namespace = block.namespace || wrapper.namespace.join(" / ");
      block.label = block.label || toTitleCase(block.type);
      if (inner && typeof inner === "object") {
        applySubagentInnerEvent(session, key, inner);
      }
      return;
    }

    if (name === HITL_INTERRUPT_EVENT_TYPE) {
      // Asked first: the approval card shows what was written.
      dropDrafts(session);
      const approval = pushInterrupt(session, event.value);
      // The orchestrator's `task` call gated before it ran: its (unspawned)
      // sub-agent card waits on this approval.
      if (approval && hitlActionRequests(approval.content).some((action) => action.toolName === "task")) {
        session.state.blocks.forEach((block, index) => {
          if (block.kind === "subagent" && !block.spawned && block.status === "pending") {
            blockForWrite<SubagentBlock>(session, index).status = "awaiting_approval";
          }
        });
      }
      // Same rule as sub-agent interrupts: never open a lone "Waiting for
      // approval" thinking block — the takeover owns the pending state. The
      // approval binds onto the stalled tool step; a chip item is the
      // fallback for interrupts that don't gate a tool call.
      //
      // The agent's questions (`ask_user`) are the exception: they have no tool
      // step to ride on, and the answers belong in the conversation's history,
      // so they always get a block of their own — its header reads "Waiting
      // for your answer…" while the takeover asks, then the item records the
      // answers. Their own block, never inside the agent's work: a question
      // and its answer are the conversation, so the "Worked for" row never
      // folds them away (`workedRow`).
      //
      // And so is an approval with nothing open to ride on: a card tool such as
      // `workflow_finish` has no tool step, and a reply that
      // goes straight to it has no thinking either — without a block the chat
      // sits empty above the takeover, as if the agent had stopped. The block
      // reads "Waiting for approval…" meanwhile, then keeps the decision.
      if (approval?.questions) {
        closeThinking(session, eventTimestamp(event));
        ensureThinking(session, eventTimestamp(event)).items.push(approval);
        closeThinking(session, eventTimestamp(event));
      } else if (approval && session.state.fold.openThinkingIndex === null) {
        ensureThinking(session, eventTimestamp(event)).items.push(approval);
      } else if (approval && session.state.fold.openThinkingIndex !== null) {
        const thinking = blockForWrite<ThinkingBlock>(
          session,
          session.state.fold.openThinkingIndex,
        );
        if (!bindInterruptToTool(thinking, approval)) {
          thinking.items.push(approval);
        }
      }
      return;
    }

    if (name === BRIDGE_HITL_RESOLVED_EVENT_TYPE) {
      const value = (event.value ?? {}) as Record<string, any>;
      const interruptId = value.interrupt_id != null ? String(value.interrupt_id) : null;
      // Per-action outcomes for a batched interrupt (index-aligned to the
      // action_requests). Map the raw {decision,reason} list to {status,reason}.
      const rawDecisions = Array.isArray(value.decisions) ? value.decisions : null;
      const decisions: TimelineHitlActionOutcome[] | undefined = rawDecisions
        ? rawDecisions.map((d: Record<string, any>) => ({
            status: d?.decision === "reject" ? "rejected" : "approved",
            reason: d?.reason ?? null,
          }))
        : undefined;
      resolveInterrupt(
        session,
        interruptId,
        value.decision,
        value.reason ?? null,
        decisions,
        askUserAnswers(value.answers),
      );
      return;
    }

    return;
  }

  if (type === "THINKING_START") {
    ensureThinking(session, eventTimestamp(event));
    return;
  }

  if (type === "THINKING_TEXT_MESSAGE_START") {
    session.state.fold.openThought = { block: -1, item: null };
    return;
  }

  if (type === "THINKING_TEXT_MESSAGE_CONTENT") {
    dropDrafts(session);
    appendThought(session, event);
    return;
  }

  if (type === "THINKING_TEXT_MESSAGE_END") {
    session.state.fold.openThought = null;
    return;
  }

  if (type === "THINKING_END") {
    closeThinking(session, eventEndTimestamp(event));
    return;
  }

  if (
    type === "TOOL_CALL_START" ||
    type === "TOOL_CALL_ARGS" ||
    type === "TOOL_CALL_END" ||
    type === "TOOL_CALL_RESULT"
  ) {
    applyToolEvent(
      session,
      event,
      foldMapForWrite(session, "toolPaths"),
      (index) => blockForWrite<ThinkingBlock>(session, index),
      (ts) => ensureThinking(session, ts),
      () => session.state.fold.openThinkingIndex,
      () => {
        const retool = session.state.fold.pendingRetool;
        session.state.fold.pendingRetool = null;
        return retool;
      },
    );
    return;
  }

  if (TEXT_DELTA_TYPES.has(type)) {
    dropDrafts(session);
    const content = ensureContent(session, eventTimestamp(event));
    content.text += String(event.delta ?? "");
    return;
  }

  if (type === "TEXT_MESSAGE_START") {
    closeThinking(session, eventTimestamp(event));
    return;
  }

  if (type === "TEXT_MESSAGE_END") {
    session.state.fold.openContentIndex = null;
    return;
  }
  // RUN_STARTED / RUN_FINISHED / RUN_ERROR / unknown types carry no timeline
  // structure; terminal state arrives via finalizeTimeline from run status.
}

/** How many of the run's interrupts still wait on the user. */
function pendingInterruptCount(state: RunTimeline): number {
  let count = 0;
  for (const item of state.interrupts) if (item.status === "pending") count += 1;
  return count;
}

export function reduceTimelineEvents(state: RunTimeline, events: RawEvent[]): RunTimeline {
  if (!events.length || state.terminal) return state;
  const session = openSession(state);
  const timing = session.state.timing!;
  // The streamed deltas never raise or resolve an interrupt, so the pending
  // count is re-read after every other event only — not once per token.
  let pending = pendingInterruptCount(session.state);
  for (const event of events) {
    if (!event || typeof event !== "object") continue;
    const seq = typeof event.seq === "number" ? event.seq : null;
    if (seq !== null && seq <= session.state.lastSeq) continue;
    try {
      applyEvent(session, event);
    } catch {
      // A malformed event must never take down the timeline; skip it.
    }
    const pendingAfter = STREAMED_DELTA_TYPES.has(event.type)
      ? pending
      : pendingInterruptCount(session.state);
    advanceRunTiming(timing, event, pending, pendingAfter);
    pending = pendingAfter;
    if (seq !== null) session.state.lastSeq = seq;
  }
  return session.state;
}

/**
 * The run ended in the middle of a call's arguments: nothing writes them any
 * more. What was written stays as the call's arguments, so its row names the
 * file and opens to it instead of showing it as being written for good.
 */
function settleWriting(session: Session): void {
  session.state.blocks.forEach((block, index) => {
    if (block.kind !== "thinking") return;
    block.items.forEach((item, at) => {
      if (item.kind !== "tool" || item.state !== "input-streaming") return;
      updateToolAt(blockForWrite<ThinkingBlock>(session, index), at, (tool) => ({
        ...tool,
        state: "input-available",
        argsText: isWholeJson(tool.argsText) ? tool.argsText : JSON.stringify(partialToolArgs(tool.argsText).values),
      }));
    });
  });
}

function isWholeJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

// The Done sentinel: fires ONLY on a terminal run status — never on
// THINKING_END — so a HITL-paused run keeps its open, done-less timeline.
export function finalizeTimeline(state: RunTimeline, status: TimelineTerminalStatus): RunTimeline {
  if (state.terminal && state.terminalStatus === status) return state;
  const session = openSession(state);
  dropDrafts(session);
  settleWriting(session);
  closeThinking(session);
  session.state.fold.openContentIndex = null;
  for (const key of Object.keys(session.state.fold.subFolds)) {
    const parentIndex = session.state.fold.subagentIndexByKey[key];
    if (parentIndex === undefined) continue;
    const subFold = subFoldForWrite(session, key)!;
    if (subFold.openThinkingIndex !== null) {
      subBlockForWrite<ThinkingBlock>(session, parentIndex, subFold.openThinkingIndex);
      subFold.openThinkingIndex = null;
    }
    subFold.openContentIndex = null;
  }
  // A sub-agent still working when the run ended ends with the run: done,
  // failed or cancelled (kept distinct). Unspawned ones (a rejected or never
  // started `task` call) are left as they are — they are not shown.
  //
  // Async tasks (plan 41) are not touched, whatever the run did: a task
  // outlives the run that started it. The run's own `task_ref` blocks carry no
  // status at all, and an `asyncTask` card's status is the task's own.
  const ended: SubagentRunStatus =
    status === "completed" ? "done" : status === "failed" ? "failed" : "cancelled";
  session.state.blocks.forEach((block, index) => {
    if (block.kind !== "subagent" || !block.spawned || block.asyncTask) return;
    if (isSubagentSettled(block) && !block.endedByRun) return;
    const write = blockForWrite<SubagentBlock>(session, index);
    write.status = ended;
    write.endedByRun = true;
  });
  session.state.terminal = true;
  session.state.terminalStatus = status;
  return session.state;
}

/**
 * The status a sub-agent card shows, or null when it is not shown at all.
 *
 * `live` is whether this run is still streaming to this view. A run that is
 * not live and not terminal (a reload mid-run, a dropped stream) never shows a
 * sub-agent as working: it is waiting on an approval when one is pending,
 * otherwise it stopped. An unspawned block (the `task` call before it ran) is
 * shown only while it can still run — never once the run is over.
 */
export function subagentRunStatus(
  block: SubagentBlock,
  timeline: Pick<RunTimeline, "terminal" | "interrupts">,
  live: boolean,
): SubagentRunStatus | null {
  // An async task's card (plan 41) reads its own status: the task keeps
  // running in the background whether or not the run beside it is live, so it
  // is never "cancelled" for want of a stream.
  if (block.asyncTask) return block.status ?? "running";
  const pending = timeline.interrupts.some((item) => item.status === "pending");
  if (!block.spawned) {
    if (timeline.terminal) return null;
    if (block.status === "awaiting_approval" && pending) return "awaiting_approval";
    return live && block.status !== "done" && block.status !== "failed" ? "pending" : null;
  }
  const status = block.status ?? "running";
  if (status !== "running" && status !== "pending") return status;
  if (live && !timeline.terminal) return "running";
  return pending ? "awaiting_approval" : "cancelled";
}

const NAMESPACE_SEPARATOR = " / ";

/**
 * The parent of each sub-agent block, by index into `blocks` (-1: the main
 * agent's own, or a parent that is not among `blocks`). The namespace path is
 * the primary link — a nested sub-agent's LangGraph namespace extends its
 * parent's, so the parent is the block with the longest namespace that is a
 * strict prefix of it (acyclic by construction). The `task` call the fold saw
 * inside a parent (`parentTaskId`) is the fallback when a namespace is missing
 * (a nested call not started yet), accepted only if it does not close a loop.
 */
export function resolveSubagentParents(blocks: SubagentBlock[]): number[] {
  const segments = blocks.map((block) =>
    block.namespace ? block.namespace.split(NAMESPACE_SEPARATOR) : null,
  );
  const indexByTask = new Map(blocks.map((block, index) => [block.taskId, index]));
  const parents = blocks.map((_, index) => {
    const own = segments[index];
    let best = -1;
    let bestLength = 0;
    if (own) {
      segments.forEach((candidate, other) => {
        if (other === index || !candidate || candidate.length >= own.length) return;
        if (candidate.length <= bestLength) return;
        if (candidate.every((part, i) => part === own[i])) {
          best = other;
          bestLength = candidate.length;
        }
      });
    }
    return best;
  });
  blocks.forEach((block, index) => {
    if (parents[index] !== -1 || !block.parentTaskId) return;
    const parent = indexByTask.get(block.parentTaskId);
    if (parent === undefined || parent === index) return;
    // Walk up from the would-be parent; reaching this block would be a loop.
    let cursor = parent;
    for (let guard = 0; cursor !== -1 && guard <= blocks.length; guard += 1) {
      if (cursor === index) return;
      cursor = parents[cursor];
    }
    parents[index] = parent;
  });
  return parents;
}

type SubagentTree = {
  /** The sub-agent blocks with no parent among the timeline's blocks. */
  roots: SubagentBlock[];
  /** Each block's own sub-agents, in the order they appear. */
  childrenOf: (block: SubagentBlock) => SubagentBlock[];
  /** Whether a block sits under another block of the same timeline. */
  isNested: (block: SubagentBlock) => boolean;
};

/**
 * A timeline's sub-agents as a tree: what the inline cards nest and the side
 * panel lists. Every sub-agent block is a top-level block of the timeline (a
 * nested one's events arrive in an envelope of their own); this says which of
 * them belong inside which.
 */
export function subagentTree(timeline: Pick<RunTimeline, "blocks">): SubagentTree {
  const blocks = timeline.blocks.filter(
    (block): block is SubagentBlock => block.kind === "subagent",
  );
  const parents = resolveSubagentParents(blocks);
  const children = new Map<SubagentBlock, SubagentBlock[]>();
  const nested = new Set<SubagentBlock>();
  const roots: SubagentBlock[] = [];
  blocks.forEach((block, index) => {
    const parent = parents[index];
    if (parent === -1) {
      roots.push(block);
      return;
    }
    nested.add(block);
    const list = children.get(blocks[parent]) ?? [];
    list.push(block);
    children.set(blocks[parent], list);
  });
  return {
    roots,
    childrenOf: (block) => children.get(block) ?? [],
    isNested: (block) => nested.has(block),
  };
}

const TERMINAL_TIMELINE_STATUSES = new Set(["completed", "cancelled", "failed"]);

function asTerminalStatus(status?: string | null): TimelineTerminalStatus | null {
  return status && TERMINAL_TIMELINE_STATUSES.has(status)
    ? (status as TimelineTerminalStatus)
    : null;
}

type LegacyMessageShape = {
  content?: string | null;
  thinking?: string[] | null;
};

function isFullEventLog(events: RawEvent[]): boolean {
  return events.some(
    (event) => event && typeof event === "object" && FULL_LOG_TYPES.has(event.type),
  );
}

// Pre-rebuild messages persisted a CUSTOM-only log (plan/subagent/HITL); text
// and thinking lived solely in the aggregated columns. Reconstruct a coarse
// [Thinking, …subagents…, Content] timeline from those aggregates so old
// conversations keep rendering forever.
function foldLegacyTimeline(
  events: RawEvent[],
  legacy: LegacyMessageShape,
  status: TimelineTerminalStatus | null,
): RunTimeline {
  // Seed the thinking block BEFORE folding the CUSTOM events so the fold's
  // block indexes (subagent positions, open-block pointers) stay valid.
  const base = createTimeline();
  const thoughts = (legacy.thinking ?? []).filter(
    (entry) => typeof entry === "string" && entry.trim(),
  );
  if (thoughts.length) {
    const items = thoughts.map((entry, index): ThinkingBlock["items"][number] => {
      const toolMatch = entry.match(/^\[tool\]\s*(.+)$/);
      if (toolMatch) {
        return {
          kind: "tool",
          id: `legacy-tool-${index}`,
          name: toolMatch[1],
          argsText: "",
          state: "output-available",
        };
      }
      return { kind: "thought", id: `legacy-thought-${index}`, text: entry };
    });
    base.blocks.push({ kind: "thinking", id: "legacy-thinking", items });
  }

  let state = reduceTimelineEvents(base, events);
  if ((legacy.content ?? "").trim()) {
    state = {
      ...state,
      blocks: [
        ...state.blocks,
        { kind: "content", id: "legacy-content", text: legacy.content ?? "" },
      ],
    };
  }
  return finalizeTimeline(state, status ?? "completed");
}

export function foldTimeline(
  events: RawEvent[] | null | undefined,
  opts?: { status?: string | null; legacyMessage?: LegacyMessageShape },
): RunTimeline {
  const safeEvents = Array.isArray(events) ? events : [];
  const terminalStatus = asTerminalStatus(opts?.status);
  const legacy = opts?.legacyMessage;
  const hasLegacyAggregates = Boolean(
    legacy && ((legacy.content ?? "").trim() || legacy.thinking?.length),
  );

  if (!isFullEventLog(safeEvents) && hasLegacyAggregates) {
    return foldLegacyTimeline(safeEvents, legacy as LegacyMessageShape, terminalStatus);
  }

  let state = reduceTimelineEvents(createTimeline(), safeEvents);
  if (terminalStatus) {
    state = finalizeTimeline(state, terminalStatus);
  }
  return state;
}

/**
 * How much work a finished run did: model calls and tool calls, the main agent
 * and its sub-agents together — the composer's "6 model calls · 3 tool calls".
 *
 * Read straight off the persisted event log rather than a fold: one
 * `TOKEN_USAGE` per settled model call (deduplicated by the call's
 * `message_id`, exactly as the bridge does when it sums tokens) and one
 * `TOOL_CALL_START` per tool call (deduplicated by `toolCallId`), whether
 * top-level, wrapped in `SUBAGENT_EVENT`, or still a legacy `RAW_SSE_EVENT`.
 */
export function countRunActivity(events: RawEvent[] | null | undefined): {
  modelCalls: number;
  toolCalls: number;
} {
  const usageIds = new Set<string>();
  const toolIds = new Set<string>();
  let anonymousCalls = 0;
  let anonymousTools = 0;

  const visit = (event: RawEvent | null | undefined): void => {
    if (!event || typeof event.type !== "string") return;
    if (event.type === "RAW_SSE_EVENT") {
      visit(parseRawSseEvent(String(event.raw_sse ?? "")));
      return;
    }
    if (event.type === "TOOL_CALL_START") {
      const id = event.toolCallId ?? event.tool_call_id;
      if (typeof id === "string" && id) toolIds.add(id);
      else anonymousTools += 1;
      return;
    }
    if (event.type !== "CUSTOM") return;
    if (event.name === SUBAGENT_EVENT_TYPE) {
      visit(event.value?.event);
      return;
    }
    if (event.name === TOKEN_USAGE_EVENT_TYPE) {
      const id = event.value?.message_id;
      if (typeof id === "string" && id) usageIds.add(id);
      else anonymousCalls += 1;
    }
  };

  for (const event of Array.isArray(events) ? events : []) visit(event);
  return { modelCalls: usageIds.size + anonymousCalls, toolCalls: toolIds.size + anonymousTools };
}

/**
 * Every source a run's event log carries (plan 42), by id — what
 * `RunTimeline.sources` holds after a fold, read straight off the log without
 * building the timeline. For the conversation's source registry, which needs
 * the sources of every settled message on screen but none of their blocks.
 * Top-level, wrapped in `SUBAGENT_EVENT`, or a legacy `RAW_SSE_EVENT`.
 */
export function collectRunSources(
  events: RawEvent[] | null | undefined,
): Record<string, CitationSource> {
  const found: Record<string, CitationSource> = {};
  const visit = (event: RawEvent | null | undefined): void => {
    if (!event || typeof event.type !== "string") return;
    if (event.type === "RAW_SSE_EVENT") {
      visit(parseRawSseEvent(String(event.raw_sse ?? "")));
      return;
    }
    if (event.type !== "CUSTOM") return;
    if (event.name === SUBAGENT_EVENT_TYPE) {
      visit(event.value?.event);
      return;
    }
    if (SOURCES_NAMES.has(String(event.name))) {
      for (const source of sourcesOf(event.value)) found[source.id] = source;
    }
  };
  for (const event of Array.isArray(events) ? events : []) visit(event);
  return found;
}

export function pendingTimelineInterrupts(
  timeline: RunTimeline | null | undefined,
): TimelineHitlApproval[] {
  if (!timeline) return [];
  return timeline.interrupts.filter((item) => item.status === "pending");
}

// Adapter feeding the SubagentCard component (the established sub-agent
// container UI) from a folded SubagentBlock: one instructions block, one
// answer block, one tools block — the card renders those sections itself.
export function subagentBlockToItem(block: SubagentBlock): SubagentItem {
  const tools: NonNullable<SubagentItem["tools"]> = [];
  const interrupts: NonNullable<SubagentItem["interrupts"]> = [];
  let text = "";
  for (const nested of block.blocks) {
    if (nested.kind === "content") {
      text += nested.text;
      continue;
    }
    for (const item of nested.items) {
      if (item.kind === "tool") {
        tools.push({
          id: item.id,
          name: item.name,
          status:
            item.state === "output-error"
              ? "error"
              : item.state === "output-available"
                ? "completed"
                : "running",
          args: item.argsText || undefined,
          result: item.result,
        });
        if (item.approval) {
          interrupts.push({ threadId: item.approval.threadId, content: item.approval.content });
        }
      } else if (item.kind === "hitl") {
        interrupts.push({ threadId: item.threadId, content: item.content });
      }
    }
  }
  return {
    id: block.taskId,
    label: block.label,
    type: block.type,
    description: block.description,
    namespace: block.namespace,
    prompt: block.prompt,
    text: text || undefined,
    tools,
    interrupts,
    startedAt: block.startedAt,
    endedAt: block.endedAt,
  };
}

// Flat thought strings in the legacy `thinking: string[]` shape — feeds
// ThinkingState consumers (transition gating, voice) that don't render blocks.
export function timelineThoughtStrings(timeline: RunTimeline | null | undefined): string[] {
  if (!timeline) return [];
  const thoughts: string[] = [];
  for (const block of timeline.blocks) {
    if (block.kind !== "thinking") continue;
    for (const item of block.items) {
      if (item.kind === "thought") thoughts.push(item.text);
      else if (item.kind === "tool") thoughts.push(`[tool] ${item.name}`);
    }
  }
  return thoughts;
}
