/**
 * Async sub-agent tasks API (plan 41 §14.4): the conversation's task tree, the
 * Stop button, a waiting task's approval, the composer's queued message, and
 * the two subscription streams — the conversation channel and one task's own
 * event stream — over SSE (`reconnecting-stream.ts`).
 *
 * Paths carry the user id like every other bridge route. §14.4 writes the
 * REST paths without it (`/conversations/{id}/tasks`), but under
 * `/v1/conversations` that collides with the existing
 * `/{user_id}/{conversation_id}` routes (GET detail, DELETE conversation) —
 * the user-scoped form is the one that cannot be mis-routed.
 */
import type { AsyncTask, ConversationChannelFrame, SidebarFrame, TaskSocketFrame } from "../types";
import { requestJson, requestVoid } from "../http";
import {
  AsyncTaskListSchema,
  AsyncTaskSchema,
  TaskBusyConversationsSchema,
  toConversationChannelFrame,
  toTaskSocketFrame,
} from "../schemas";
import { transformConversationSummary, transformInferenceRun, transformScheduledTask } from "../consts";
import { toResumeWireBody, type ResumeInferenceRunBody } from "./inference";
import { CONVERSATIONS_BASE_PATH, TASKS_BASE_PATH } from "./paths";
import { runReconnectingStream } from "./reconnecting-stream";
import { i18n } from "../i18n";

const segment = encodeURIComponent;

/** The conversation's task tree (every depth, flat), from the bridge's mirror. */
export async function listConversationTasks(
  userId: string,
  conversationId: string,
  signal?: AbortSignal,
): Promise<AsyncTask[]> {
  return requestJson(
    `${CONVERSATIONS_BASE_PATH}/${segment(userId)}/${segment(conversationId)}/tasks`,
    {
      schema: AsyncTaskListSchema,
      signal,
      fallbackMessage: i18n.t("common:errors.api.failedLoadBackgroundTasks"),
    },
  );
}

/**
 * The user's conversations whose background tasks are still working. The
 * sidebar polls it while a row spins for tasks, so rows of conversations that
 * are not open start and stop spinning on their own.
 */
export async function listTaskBusyConversations(userId: string, signal?: AbortSignal): Promise<string[]> {
  return requestJson(`${TASKS_BASE_PATH}/${segment(userId)}/active-conversations`, {
    schema: TaskBusyConversationsSchema,
    signal,
    fallbackMessage: i18n.t("common:errors.api.failedLoadConversationsWithBackground"),
  });
}

/** Stop a task and its whole subtree; answers the task as it now stands. */
export async function cancelAsyncTask(userId: string, taskId: string): Promise<AsyncTask> {
  return requestJson(`${TASKS_BASE_PATH}/${segment(userId)}/${segment(taskId)}/cancel`, {
    method: "POST",
    csrf: true,
    schema: AsyncTaskSchema,
    fallbackMessage: i18n.t("common:errors.api.taskCouldNotStopped"),
  });
}

/** The user's decision on a `waiting` task's approval — the body of a run resume. */
export async function resumeAsyncTask(
  userId: string,
  taskId: string,
  body: ResumeInferenceRunBody,
): Promise<AsyncTask> {
  return requestJson(`${TASKS_BASE_PATH}/${segment(userId)}/${segment(taskId)}/resume`, {
    method: "POST",
    csrf: true,
    body: toResumeWireBody(body),
    schema: AsyncTaskSchema,
    fallbackMessage: i18n.t("common:errors.api.failedSendDecision"),
  });
}

/** Cancel one of the conversation's queued composer messages before it is sent. */
export async function deleteQueuedMessage(
  userId: string,
  conversationId: string,
  messageId: string,
): Promise<void> {
  await requestVoid(
    `${CONVERSATIONS_BASE_PATH}/${segment(userId)}/${segment(conversationId)}/queued-messages/${segment(messageId)}`,
    {
      method: "DELETE",
      csrf: true,
      fallbackMessage: i18n.t("common:errors.api.queuedMessageCouldNotCancelled"),
    },
  );
}

/**
 * Follow the conversation channel until `signal` aborts: task tree changes,
 * every run that starts, and the queue. `onOpen` fires on every
 * (re)connect — frames sent during a gap are not replayed, so the caller
 * re-reads the tree then.
 */
export function connectConversationChannel(
  userId: string,
  conversationId: string,
  onFrame: (frame: ConversationChannelFrame) => void,
  options: { signal?: AbortSignal; onOpen?: () => void } = {},
): Promise<void> {
  return runReconnectingStream(
    `${CONVERSATIONS_BASE_PATH}/${segment(userId)}/${segment(conversationId)}`,
    {
      onOpen: options.onOpen,
      onFrame: (raw) => {
        const frame = toConversationChannelFrame(raw);
        if (!frame) return;
        if (frame.type === "run_started") {
          onFrame({
            type: "run_started",
            run: transformInferenceRun(frame.run),
            fromQueue: frame.fromQueue,
          });
          return;
        }
        if (frame.type === "conversations") {
          onFrame({
            type: "conversations",
            conversations: frame.conversations.map(transformConversationSummary),
            run: frame.run ? transformInferenceRun(frame.run) : null,
          });
          return;
        }
        if (frame.type === "task" || frame.type === "task_activity" || frame.type === "queue") {
          onFrame(frame);
          return;
        }
        onFrame(toSidebarFrame(frame));
      },
    },
    options.signal,
  );
}

type WireSidebarFrame = Extract<
  NonNullable<ReturnType<typeof toConversationChannelFrame>>,
  { type: SidebarFrame["type"] }
>;

/** A change of the person's list, its row or schedule mapped to the app's shape. */
const toSidebarFrame = (frame: WireSidebarFrame): SidebarFrame => {
  if (frame.type === "conversation")
    return {
      type: "conversation",
      conversation: { ...transformConversationSummary(frame.conversation), isWaiting: frame.waiting ?? undefined },
    };
  if (frame.type === "scheduled_task") return { type: "scheduled_task", task: transformScheduledTask(frame.task) };
  return frame;
};

const SIDEBAR_FRAMES: readonly string[] = [
  "conversation",
  "conversation_removed",
  "conversation_groups",
  "scheduled_task",
  "scheduled_task_removed",
] satisfies SidebarFrame["type"][];

/**
 * Follow the person's conversation list until `signal` aborts, for a screen
 * with no conversation open: an open one's channel carries the same frames.
 */
export function connectSidebarChannel(
  userId: string,
  onFrame: (frame: SidebarFrame) => void,
  options: { signal?: AbortSignal; onOpen?: () => void } = {},
): Promise<void> {
  return runReconnectingStream(
    `${CONVERSATIONS_BASE_PATH}/${segment(userId)}/sidebar`,
    {
      onOpen: options.onOpen,
      onFrame: (raw) => {
        const frame = toConversationChannelFrame(raw);
        if (frame && SIDEBAR_FRAMES.includes(frame.type)) onFrame(toSidebarFrame(frame as WireSidebarFrame));
      },
    },
    options.signal,
  );
}

/**
 * Follow one task's live events (the drill-down) until its terminal frame or
 * `signal` aborts. `since` is read on every (re)connect, so a reconnect resumes
 * after the last event the caller applied.
 */
export function connectTaskStream(
  userId: string,
  taskId: string,
  onFrame: (frame: TaskSocketFrame) => void,
  options: { signal?: AbortSignal; since?: () => string | null } = {},
): Promise<void> {
  return runReconnectingStream(
    `${TASKS_BASE_PATH}/${segment(userId)}/${segment(taskId)}`,
    {
      since: () => options.since?.() ?? null,
      onFrame: (raw) => {
        const frame = toTaskSocketFrame(raw);
        if (!frame) return;
        onFrame(frame);
        return frame.type === "terminal" ? "done" : undefined;
      },
    },
    options.signal,
  );
}
