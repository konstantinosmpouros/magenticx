// ------------------------------------------------------
// Async sub-agent tasks (plan 41) — the wire shapes of the bridge's task
// routes and sockets, and the client-side tree they fold into. A task is one
// sub-agent at any depth, running in the background on its own lifecycle: it
// outlives the run that started it, so it is held per conversation, not inside
// a run's timeline.
// ------------------------------------------------------
import type { AsyncTask, AsyncTaskFrameEvent, AsyncTaskStatus, QueuedMessage } from "../schemas";
import type { ConversationGroup, ConversationSummary } from "./conversations";
import type { InferenceRun } from "./inference";
import type { ScheduledTask } from "./tasks";
import type { RunTimeline } from "./timeline";

// The wire contracts are inferred from their Zod schemas (see `../schemas`), so
// the validator and the type cannot drift.
export type {
  AsyncTask,
  AsyncTaskFrameEvent,
  AsyncTaskStatus,
  QueuedMessage,
  TaskNotice,
  TaskSocketFrame,
} from "../schemas";

/** What a working task does now, said over the conversation channel: its latest tool call, or that it writes. */
export type TaskActivity =
  | { kind: "tool"; name: string; args: Record<string, unknown> }
  | { kind: "writing" };

/**
 * One frame of the conversation channel (`/conversations/{user}/{id}/ws`), with
 * a `run_started` run already mapped to the app's run shape.
 */
export type ConversationChannelFrame =
  | { type: "task"; event: AsyncTaskFrameEvent; task: AsyncTask }
  | { type: "task_activity"; taskId: string; activity: TaskActivity }
  | { type: "run_started"; run: InferenceRun; fromQueue: boolean }
  | { type: "queue"; queuedMessages: QueuedMessage[] }
  /** The agent started a conversation (`run`: its run), or renamed, pinned or archived some. */
  | { type: "conversations"; conversations: ConversationSummary[]; run: InferenceRun | null }
  | SidebarFrame;

/** What changed in the person's conversation list, on any device: a row as it now is, one deleted, or their groups. */
export type SidebarFrame =
  /** `isWaiting`: whether its answer is paused on an approval; undefined when the change does not say. */
  | { type: "conversation"; conversation: ConversationSummary }
  | { type: "conversation_removed"; conversationId: string }
  /** Every group as it now is. */
  | { type: "conversation_groups"; groups: ConversationGroup[] }
  /** A schedule as it now is: made, changed, or one of its runs began, waits or ended. */
  | { type: "scheduled_task"; task: ScheduledTask }
  | { type: "scheduled_task_removed"; taskId: string };

/**
 * One node's live view, fed by its own socket while it is open (drill-down)
 * or waiting on an approval: its AG-UI events folded by the same reducer as a
 * top-level run, and the stream id a reconnect resumes from.
 */
export type AsyncTaskNodeView = {
  timeline: RunTimeline;
  /** The last stream entry applied; the socket's `since` on reconnect. */
  lastSeq: string | null;
};

/**
 * The conversation's task tree. Flat by id — the parent/child links are read
 * off `parentTaskId` when it is drawn — so frames can land in any order: a
 * child before its parent, a status before its start.
 */
export type AsyncTaskTreeState = {
  conversationId: string | null;
  tasks: Record<string, AsyncTask>;
  /**
   * Monotonic per-state counter, bumped by every frame. A task's entry in
   * `touchedAt` says when a frame last wrote it, so a hydration (`GET …/tasks`)
   * that was in flight meanwhile cannot overwrite a newer frame.
   */
  clock: number;
  touchedAt: Record<string, number>;
  /**
   * Stop requests: the epoch ms the user pressed Stop. Shown as "Stopping…"
   * until the task settles; kept a little longer after it settled cancelled,
   * so a status frame emitted before the cancel cannot revive it.
   */
  stopRequestedAt: Record<string, number>;
  nodes: Record<string, AsyncTaskNodeView>;
  /** What each task last said it does. Live only: empty after a reload, until its next action. */
  activity: Record<string, TaskActivity>;
};

/**
 * How a task's card reads: its wire status, or `stopping` between the Stop
 * click and the cancel landing.
 */
export type AsyncTaskDisplayStatus = AsyncTaskStatus | "stopping";
