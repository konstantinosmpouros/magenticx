/**
 * Adapter from the conversation's background task tree (plan 41) to the
 * established sub-agent card chrome — `SubagentTreeCard` / `SubagentCard` draw
 * an async task exactly as they draw a blocking sub-agent, fed here instead of
 * by a run's fold: a task becomes a `SubagentBlock` flagged `asyncTask` (so no
 * run status can end it), and a `SubagentItem` that also says what the task
 * does now and for how long it has worked.
 */
import { quotedTitle } from "@/features/chat/lib/conversationTools";
import { i18n } from "@/shared/lib/i18n";
import {
  isTaskSettled,
  subagentBlockToItem,
  taskChildrenIndex,
  taskDisplayStatus,
  toTitleCase,
} from "@/features/inference";
import { formatCompactTokens } from "@/shared/lib/utils";
import { latestStepTitle } from "./cotTitle";
import type { McpToolOriginOf } from "./mcpToolDirectory";
import type {
  AsyncTask,
  AsyncTaskDisplayStatus,
  AsyncTaskNodeView,
  AsyncTaskStatus,
  AsyncTaskTreeState,
  ContentBlock,
  SubagentBlock,
  SubagentItem,
  SubagentRunStatus,
  TaskNotice,
  ThinkingBlock,
} from "@/shared/lib/types";

/** A task's status in the card's vocabulary (the badge, the running light). */
export function taskSubagentStatus(status: AsyncTaskDisplayStatus): SubagentRunStatus {
  switch (status) {
    case "pending":
      return "pending";
    case "running":
      return "running";
    case "waiting_children":
      return "waiting_children";
    case "waiting_parent":
      return "waiting_parent";
    case "waiting":
      return "awaiting_approval";
    case "stopping":
      return "stopping";
    case "success":
      return "done";
    case "error":
      return "failed";
    case "cancelled":
      return "cancelled";
  }
}

/** Whether a task can still be stopped: working, waiting, and not already stopping. */
export function canStopTask(status: AsyncTaskDisplayStatus | null): boolean {
  return status !== null && status !== "stopping" && !isTaskSettled(status);
}

/** "<1s", "42s", "2m 14s", "1h 05m". */
export function formatTaskDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 1) return i18n.t("chat:agentDuration.lessThanSecond");
  if (seconds < 60) return i18n.t("chat:agentDuration.s", { s: seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return i18n.t("chat:agentDuration.ms", { m: minutes, s: String(seconds % 60).padStart(2, "0") });
  const hours = Math.floor(minutes / 60);
  return i18n.t("chat:agentDuration.hm", { h: hours, m: String(minutes % 60).padStart(2, "0") });
}

/**
 * How long the task has worked: until now while it works, until it settled
 * once it did. Null without a start time (nothing honest to show).
 */
export function taskElapsedLabel(task: AsyncTask, now: number): string | null {
  if (task.startedAt === null) return null;
  const end = isTaskSettled(task.status) ? (task.settledAt ?? null) : now;
  if (end === null || end < task.startedAt) return null;
  return formatTaskDuration(end - task.startedAt);
}

/**
 * What a working task is doing right now, from its live events: its latest
 * step in words, and how many tools it has run. Null until the first arrives.
 */
export function taskLatestStep(
  node: AsyncTaskNodeView | undefined,
  originOf?: McpToolOriginOf | null,
): { text: string; toolRuns: number } | null {
  if (!node) return null;
  const blocks = nodeBlocks(node).filter((block) => block.kind === "thinking" || block.text.trim());
  const last = blocks[blocks.length - 1];
  if (!last) return null;
  const text =
    last.kind === "content" ? i18n.t("chat:agentMap.writing") : latestStepTitle(last.items, originOf);
  const toolRuns = blocks.reduce(
    (count, block) =>
      block.kind === "thinking" ? count + block.items.filter((item) => item.kind === "tool").length : count,
    0,
  );
  return { text: text ?? i18n.t("chat:agentMap.starting"), toolRuns };
}

/**
 * What a working task's card says it does: the action it announced last, else
 * the latest step of its events where a screen has them open. Null when
 * neither is known (just started, or the page was reloaded meanwhile).
 */
function taskDoing(
  tree: AsyncTaskTreeState,
  taskId: string,
  originOf?: McpToolOriginOf | null,
): SubagentItem["doing"] | null {
  const activity = tree.activity[taskId];
  if (activity?.kind === "writing") return { text: i18n.t("chat:subagentCard.typing"), writing: true };
  const text = activity
    ? latestStepTitle(
        [{ kind: "tool", id: taskId, name: activity.name, argsText: JSON.stringify(activity.args), state: "input-available" }],
        originOf,
      )
    : taskLatestStep(tree.nodes[taskId], originOf)?.text;
  return text ? { text, writing: false } : null;
}

/** "1.2K in · 340 out", or null before the task used any tokens. */
export function taskUsageLabel(usage: AsyncTask["usage"]): string | null {
  if (!usage.inputTokens && !usage.outputTokens) return null;
  return i18n.t("chat:taskTree.usage", {
    input: formatCompactTokens(usage.inputTokens),
    output: formatCompactTokens(usage.outputTokens),
  });
}

// The node's own steps and answer, in the two block kinds the card draws. Its
// `task_ref` blocks are its children, which the card nests as cards instead.
function nodeBlocks(node: AsyncTaskNodeView | undefined): (ThinkingBlock | ContentBlock)[] {
  if (!node) return [];
  return node.timeline.blocks.filter(
    (block): block is ThinkingBlock | ContentBlock =>
      block.kind === "thinking" || block.kind === "content",
  );
}

/**
 * One task as a sub-agent block. Its steps come from the node's live events
 * when its socket is open; otherwise the card shows what the tree knows — the
 * result preview, or the error — as the response.
 */
export function taskToSubagentBlock(
  task: AsyncTask,
  status: AsyncTaskDisplayStatus,
  node?: AsyncTaskNodeView,
): SubagentBlock {
  const blocks = nodeBlocks(node);
  const hasText = blocks.some((block) => block.kind === "content" && block.text.trim());
  const fallback = task.resultPreview ?? (task.status === "error" ? task.error : null);
  if (!hasText && fallback) {
    blocks.push({ kind: "content", id: `task-preview:${task.taskId}`, text: fallback });
  }
  return {
    kind: "subagent",
    id: `task:${task.taskId}`,
    taskId: task.taskId,
    type: task.name,
    label: toTitleCase(task.name),
    description: task.description || undefined,
    prompt: task.description || undefined,
    parentTaskId: task.parentTaskId ?? undefined,
    spawned: true,
    asyncTask: true,
    status: taskSubagentStatus(status),
    startedAt: task.startedAt ?? undefined,
    endedAt: task.settledAt ?? undefined,
    blocks,
  };
}

/** The card's view model: the block's, plus what the task does and its time. */
function taskSubagentItem(
  task: AsyncTask,
  block: SubagentBlock,
  now: number,
  doing: SubagentItem["doing"] | null,
): SubagentItem {
  const item = subagentBlockToItem(block);
  const elapsed = taskElapsedLabel(task, now);
  return {
    ...item,
    ...(doing ? { doing } : {}),
    ...(elapsed ? { elapsedLabel: elapsed } : {}),
  };
}

export type TaskCardTree = {
  /** The given roots, as cards. */
  roots: SubagentBlock[];
  childrenOf: (block: SubagentBlock) => SubagentBlock[];
  statusOf: (block: SubagentBlock) => SubagentRunStatus | null;
  itemOf: (block: SubagentBlock) => SubagentItem;
  /** The task behind a card (its id, its display status). */
  taskOf: (block: SubagentBlock) => { task: AsyncTask; status: AsyncTaskDisplayStatus } | null;
};

/**
 * The subtree under `roots`, in the shape `SubagentTreeCard` walks. Children
 * are found by `parentTaskId` at every depth; a task whose parent is not in
 * the tree yet is simply not reached (it shows once its parent arrives).
 */
export function buildTaskCardTree(
  tree: AsyncTaskTreeState,
  roots: AsyncTask[],
  now: number,
  originOf?: McpToolOriginOf | null,
): TaskCardTree {
  const children = taskChildrenIndex(tree);
  const blocks = new Map<string, SubagentBlock>();
  const statuses = new Map<string, AsyncTaskDisplayStatus>();
  const blockOf = (task: AsyncTask): SubagentBlock => {
    const cached = blocks.get(task.taskId);
    if (cached) return cached;
    const status = taskDisplayStatus(tree, task.taskId) ?? task.status;
    statuses.set(task.taskId, status);
    const block = taskToSubagentBlock(task, status, tree.nodes[task.taskId]);
    blocks.set(task.taskId, block);
    return block;
  };
  return {
    roots: roots.map(blockOf),
    childrenOf: (block) => (children.get(block.taskId) ?? []).map(blockOf),
    statusOf: (block) => block.status ?? null,
    itemOf: (block) => {
      const task = tree.tasks[block.taskId];
      return task ? taskSubagentItem(task, block, now, taskDoing(tree, task.taskId, originOf)) : subagentBlockToItem(block);
    },
    taskOf: (block) => {
      const task = tree.tasks[block.taskId];
      if (!task) return null;
      return { task, status: statuses.get(block.taskId) ?? task.status };
    },
  };
}

const outcomeKey = (status: AsyncTaskStatus): "failed" | "stopped" | "finished" =>
  status === "error" ? "failed" : status === "cancelled" ? "stopped" : "finished";

/** The line of a conversation the agent had started, told by its title: "“Rome hotels” finished · 2m 14s". */
export function conversationNoticeText(notice: TaskNotice): string {
  const head = i18n.t(`chat:taskTree.settled.${outcomeKey(notice.status)}`, { name: quotedTitle(notice.name) });
  return notice.durationMs !== null
    ? i18n.t("chat:taskTree.notice", { head, duration: formatTaskDuration(notice.durationMs) })
    : head;
}
