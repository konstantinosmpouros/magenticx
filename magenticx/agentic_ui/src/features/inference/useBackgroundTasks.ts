/**
 * The open conversation's background tasks (plan 41 §3.9) and its composer
 * queue (§3.6) — the live side of the async sub-agent tree.
 *
 * Owns three subscriptions and the state they feed:
 *   - the task tree: `GET …/tasks` on open and after every channel (re)connect,
 *     plus the conversation channel's `task` frames (folded by `taskTree.ts`);
 *   - the conversation channel's `run_started` frames — every run of the
 *     conversation, whichever screen or part of the server started it — handed
 *     to `onRunStarted`, its `queue` frames (the queued chip) and its
 *     `conversations` frames (the agent started or changed some of the user's);
 *   - one task socket per node that needs live events: the node open in the
 *     drill-down, and every task waiting on an approval (the approval card
 *     needs the interrupt the task's events carry).
 *
 * The run engine (`useInferenceRuns`) is untouched by tasks: a task's life is
 * not a run's, which is the whole point of the plan.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  cancelAsyncTask,
  connectConversationChannel,
  connectTaskStream,
  deleteQueuedMessage,
  listConversationTasks,
  resumeAsyncTask,
  type ResumeInferenceRunBody,
} from "@/shared/lib/api";
import { i18n } from "@/shared/lib/i18n";
import { toastError } from "@/shared/lib/toast";
import type {
  AsyncTaskTreeState,
  ConversationChannelFrame,
  ConversationSummary,
  SidebarFrame,
  InferenceRun,
  QueuedMessage,
  ToastFn,
} from "@/shared/lib/types";
import {
  applyTaskActivity,
  applyTaskFrame,
  applyTaskSocketFrame,
  createTaskTree,
  failTaskStop,
  hydrateTaskTree,
  isTaskSettled,
  requestTaskStop,
  STOP_GRACE_MS,
} from "./taskTree";

type UseBackgroundTasksOptions = {
  userId: string | null;
  /**
   * The open conversation, or null for none (a new chat, a shared view). Only
   * a persisted conversation has tasks or a channel.
   */
  conversationId: string | null;
  /** A run began in the conversation, this screen's own included. */
  onRunStarted: (run: InferenceRun, meta: { fromQueue: boolean }) => void;
  /** The agent started a conversation (`run`: its run), or renamed, pinned or archived some. */
  onConversationsChanged: (changed: ConversationSummary[], run: InferenceRun | null) => void;
  /** Something changed in the person's list: this channel carries it, so a screen needs one connection. */
  onSidebarFrame?: (frame: SidebarFrame) => void;
  /** The channel opened, first or again: what was announced before it did not arrive. */
  onChannelOpen?: () => void;
  toast: ToastFn;
};

export type BackgroundTasks = {
  tree: AsyncTaskTreeState;
  /**
   * The task a click asked to see, at any depth. The chat's page opens it in the
   * conversation's side panel and clears this.
   */
  openTaskId: string | null;
  openTask: (taskId: string | null) => void;
  /**
   * Stream a task's events: the view of one agent's work, in the side panel or
   * the agent map, reads its node timeline while it is open.
   */
  viewTask: (taskId: string | null) => void;
  /** The same for several tasks at once: what the conversation used reads every agent's work. */
  viewTasks: (taskIds: readonly string[]) => void;
  /** Stop a task and its subtree: "Stopping…" at once, the frames confirm it. */
  stopTask: (taskId: string) => Promise<void>;
  /** The user's decision on a waiting task's approval. */
  resumeTask: (taskId: string, body: ResumeInferenceRunBody) => Promise<void>;
  /** The bridge accepted a decision for this interrupt; its marker may not have landed yet. */
  isDecisionSent: (interruptId: string) => boolean;
  /** The conversation's queued messages, oldest first. */
  queuedMessages: QueuedMessage[];
  /** The send was queued (a 202): show the queue the bridge answered with. */
  holdQueuedMessages: (messages: QueuedMessage[]) => void;
  /** Cancel one queued message (its line's ×); resolves to what was cancelled. */
  cancelQueuedMessage: (messageId: string) => Promise<QueuedMessage | null>;
};

// Re-read the tree after a reconnect at most this often: a flapping socket must
// not turn into a request storm.
const REHYDRATE_MIN_INTERVAL_MS = 2_000;

export function useBackgroundTasks({
  userId,
  conversationId,
  onRunStarted,
  onConversationsChanged,
  onSidebarFrame,
  onChannelOpen,
  toast,
}: UseBackgroundTasksOptions): BackgroundTasks {
  const [tree, setTree] = useState<AsyncTaskTreeState>(() => createTaskTree(conversationId));
  // Mirror of `tree`: socket callbacks fold onto the latest state synchronously
  // and must not race React's batched updates (the same reason as runsRef in
  // useInferenceRuns).
  const treeRef = useRef(tree);
  const [openTaskId, setOpenTaskId] = useState<string | null>(null);
  const [viewedTaskIds, setViewedTaskIds] = useState<readonly string[]>([]);
  const [queuedMessages, setQueuedMessages] = useState<QueuedMessage[]>([]);
  const queuedRef = useRef<QueuedMessage[]>([]);
  const [sentDecisions, setSentDecisions] = useState<ReadonlySet<string>>(() => new Set());
  const onRunStartedRef = useRef(onRunStarted);
  const onConversationsChangedRef = useRef(onConversationsChanged);
  const onSidebarFrameRef = useRef(onSidebarFrame);
  const onChannelOpenRef = useRef(onChannelOpen);
  const lastHydrateRef = useRef(0);
  // Re-reads the open conversation's tree (set by the channel effect).
  const hydrateRef = useRef<((force: boolean) => void) | null>(null);

  useEffect(() => {
    onRunStartedRef.current = onRunStarted;
    onConversationsChangedRef.current = onConversationsChanged;
    onSidebarFrameRef.current = onSidebarFrame;
    onChannelOpenRef.current = onChannelOpen;
  }, [onChannelOpen, onConversationsChanged, onRunStarted, onSidebarFrame]);

  const update = useCallback((fold: (state: AsyncTaskTreeState) => AsyncTaskTreeState) => {
    const next = fold(treeRef.current);
    if (next === treeRef.current) return;
    treeRef.current = next;
    setTree(next);
  }, []);

  const setQueued = useCallback((messages: QueuedMessage[]) => {
    queuedRef.current = messages;
    setQueuedMessages(messages);
  }, []);

  // ---- The tree and the conversation channel, per conversation ----
  useEffect(() => {
    const fresh = createTaskTree(conversationId);
    treeRef.current = fresh;
    setTree(fresh);
    setOpenTaskId(null);
    setQueued([]);
    setSentDecisions(new Set());
    lastHydrateRef.current = 0;
    if (!userId || !conversationId) return undefined;

    const controller = new AbortController();
    const hydrate = (force: boolean) => {
      const now = Date.now();
      if (!force && now - lastHydrateRef.current < REHYDRATE_MIN_INTERVAL_MS) return;
      lastHydrateRef.current = now;
      const issuedAt = treeRef.current.clock;
      listConversationTasks(userId, conversationId, controller.signal)
        .then((tasks) => {
          if (controller.signal.aborted) return;
          update((state) => hydrateTaskTree(state, tasks, issuedAt, Date.now()));
        })
        .catch((error: unknown) => {
          // Not fatal: the channel's frames still build the tree, and the next
          // reconnect re-reads it. No toast — nothing the user can act on.
          if (import.meta.env.DEV && (error as { name?: string })?.name !== "AbortError") {
            console.warn("Failed to load the conversation's background tasks:", error);
          }
        });
    };

    const onFrame = (frame: ConversationChannelFrame) => {
      if (frame.type === "task") {
        update((state) => applyTaskFrame(state, frame.task, frame.event, Date.now()));
        return;
      }
      if (frame.type === "task_activity") {
        update((state) => applyTaskActivity(state, frame.taskId, frame.activity));
        return;
      }
      if (frame.type === "queue") {
        setQueued(frame.queuedMessages);
        return;
      }
      if (frame.type === "conversations") {
        onConversationsChangedRef.current(frame.conversations, frame.run);
        return;
      }
      if (
        frame.type === "conversation" ||
        frame.type === "conversation_removed" ||
        frame.type === "conversation_groups"
      ) {
        onSidebarFrameRef.current?.(frame);
        return;
      }
      // run_started from the queue: the `queue` frame published just before it
      // already says what is left — a batch went out, later messages may wait.
      const fromQueue = frame.fromQueue;
      onRunStartedRef.current(frame.run, { fromQueue });
    };

    hydrateRef.current = hydrate;
    hydrate(true);
    void connectConversationChannel(userId, conversationId, onFrame, {
      signal: controller.signal,
      // Frames sent while the socket was down are not replayed: re-read the
      // tree on every reconnect (the first open is covered by the read above).
      onOpen: () => {
        hydrate(false);
        onChannelOpenRef.current?.();
      },
    }).catch((error: unknown) => {
      // A refused channel (4403/4404 — e.g. a bridge without plan 41 yet) or an
      // ended session: the tree stays as hydrated, the chat works without it.
      if (import.meta.env.DEV && (error as { name?: string })?.name !== "AbortError") {
        console.warn("Conversation channel closed:", error);
      }
    });

    return () => {
      hydrateRef.current = null;
      controller.abort();
    };
  }, [conversationId, setQueued, update, userId]);

  // ---- One socket per node that needs live events ----
  // The agents whose work is open, and every task waiting on an approval. Keyed by the
  // sorted id list so a status frame that does not change the set does not
  // tear the sockets down.
  // Each id carries whether its task is settled: a node's socket ends at the
  // settle, so a task the orchestrator continues changes the key and its
  // open view reconnects and streams again, without a reload.
  const watchedKey = useMemo(() => {
    const ids = new Set<string>();
    for (const id of viewedTaskIds) if (tree.tasks[id]) ids.add(id);
    for (const task of Object.values(tree.tasks)) {
      if (task.status === "waiting") ids.add(task.taskId);
    }
    return [...ids]
      .sort()
      .map((id) => `${id}:${isTaskSettled(tree.tasks[id].status) ? "settled" : "live"}`)
      .join("|");
  }, [tree.tasks, viewedTaskIds]);

  const nodeControllersRef = useRef<Map<string, AbortController>>(new Map());
  // Each watched node's state ("settled" / "live") when its socket was opened.
  const nodeStatesRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    const controllers = nodeControllersRef.current;
    const states = new Map(
      (watchedKey ? watchedKey.split("|") : []).map((entry) => {
        const cut = entry.lastIndexOf(":");
        return [entry.slice(0, cut), entry.slice(cut + 1)] as const;
      }),
    );
    const watched = new Set(states.keys());
    for (const [taskId, controller] of controllers) {
      const reopened = nodeStatesRef.current.get(taskId) === "settled" && states.get(taskId) === "live";
      if (!watched.has(taskId) || reopened) {
        // Gone from view, or running again: a socket opened on the settled
        // task has nothing more to say — open a fresh one below.
        controller.abort();
        controllers.delete(taskId);
      }
    }
    nodeStatesRef.current = states;
    if (!userId) return;
    for (const taskId of watched) {
      if (controllers.has(taskId)) continue;
      const controller = new AbortController();
      controllers.set(taskId, controller);
      void connectTaskStream(
        userId,
        taskId,
        (frame) => update((state) => applyTaskSocketFrame(state, taskId, frame, Date.now())),
        {
          signal: controller.signal,
          since: () => treeRef.current.nodes[taskId]?.lastSeq ?? null,
        },
      )
        .catch(() => {
          // Refused for good (pruned, or not this user's): the card keeps what
          // the tree knows; nothing to retry.
        })
        .finally(() => {
          if (controllers.get(taskId) === controller) controllers.delete(taskId);
        });
    }
  }, [update, userId, watchedKey]);

  // Close every node socket when the conversation (or the user) changes.
  useEffect(() => {
    const controllers = nodeControllersRef.current;
    return () => {
      for (const controller of controllers.values()) controller.abort();
      controllers.clear();
    };
  }, [conversationId, userId]);

  // ---- Actions ----
  const stopTask = useCallback(
    async (taskId: string) => {
      if (!userId) return;
      const task = treeRef.current.tasks[taskId];
      if (!task || isTaskSettled(task.status)) return;
      update((state) => requestTaskStop(state, taskId, Date.now()));
      try {
        const answer = await cancelAsyncTask(userId, taskId);
        update((state) => applyTaskFrame(state, answer, "TASK_STATUS", Date.now()));
        // For the grace window a frame that would revive the stopped task is
        // taken as stale. If the orchestrator really continued it meanwhile,
        // re-reading the tree once the window closes shows it running again.
        window.setTimeout(() => hydrateRef.current?.(true), STOP_GRACE_MS + 500);
      } catch (error) {
        update((state) => failTaskStop(state, taskId));
        toastError(toast, i18n.t("inference:toasts.stopTaskFailed"), error);
      }
    },
    [toast, update, userId],
  );

  const resumeTask = useCallback(
    async (taskId: string, body: ResumeInferenceRunBody) => {
      if (!userId) throw new Error("Not authenticated.");
      try {
        const answer = await resumeAsyncTask(userId, taskId, body);
        update((state) => applyTaskFrame(state, answer, "TASK_STATUS", Date.now()));
        setSentDecisions((prev) => new Set(prev).add(body.interruptId));
      } catch (error) {
        toastError(toast, i18n.t("inference:toasts.decisionFailed"), error);
        throw error;
      }
    },
    [toast, update, userId],
  );

  const viewTask = useCallback((taskId: string | null) => setViewedTaskIds(taskId ? [taskId] : []), []);

  const isDecisionSent = useCallback(
    (interruptId: string) => sentDecisions.has(interruptId),
    [sentDecisions],
  );

  const holdQueuedMessages = useCallback(
    (messages: QueuedMessage[]) => setQueued(messages),
    [setQueued],
  );

  const cancelQueuedMessage = useCallback(
    async (messageId: string) => {
      const before = queuedRef.current;
      const held = before.find((message) => message.id === messageId);
      if (!userId || !conversationId || !held) return null;
      // Optimistic: the line goes at once; it comes back if the bridge refuses.
      setQueued(before.filter((message) => message.id !== messageId));
      try {
        await deleteQueuedMessage(userId, conversationId, messageId);
        return held;
      } catch (error) {
        // 404: it already went out (or was read, or cancelled elsewhere) — nothing to undo.
        if ((error as { status?: number })?.status === 404) return null;
        setQueued(queuedRef.current.some((m) => m.id === messageId) ? queuedRef.current : before);
        toastError(toast, i18n.t("inference:toasts.cancelQueuedFailed"), error);
        return null;
      }
    },
    [conversationId, setQueued, toast, userId],
  );

  return {
    tree,
    openTaskId,
    openTask: setOpenTaskId,
    viewTask,
    viewTasks: setViewedTaskIds,
    stopTask,
    resumeTask,
    isDecisionSent,
    queuedMessages,
    holdQueuedMessages,
    cancelQueuedMessage,
  };
}
