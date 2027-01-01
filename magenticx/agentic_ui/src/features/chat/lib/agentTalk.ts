/**
 * The talk between agents one step apart (plan 56), as the conversation shows
 * it: which tool steps leave the chain of thought to become rows of their own
 * (a message sent, a look into a session), and what a look found, read from
 * the tool's plain text. A conversation the agent started (plan 57) and a schedule
 * it made leave it the same way. Pure; the rows are `message_parts/AgentTalk.tsx`,
 * `message_parts/StartedConversationRow.tsx` and `message_parts/ScheduleCard.tsx`.
 */
import { asToolArgs, parseToolArgs } from "@/features/chat/lib/toolPresentation";
import type {
  TaskNotice, TaskRefBlock, TimelineBlock, TimelineToolExecution, ThinkingBlock,
} from "@/shared/lib/types";

import { parseStartedConversation, START_CONVERSATION_TOOL } from "./conversationTools";
import { CREATE_SCHEDULE_TOOL, parseMadeSchedule, UPDATE_SCHEDULE_TOOL } from "./scheduleTools";
import { stepFailed } from "./toolOutcome";

export const MESSAGE_AGENT_TOOL = "message_agent";
/** A look into a sub-agent's work: today's name, and the one saved conversations have. */
const CHECK_SUBAGENT_TOOLS: readonly string[] = ["check_subagent", "check_session"];
export const isSubagentCheck = (tool: string): boolean => CHECK_SUBAGENT_TOOLS.includes(tool);

const startedBy = (item: TimelineToolExecution) =>
  item.name === START_CONVERSATION_TOOL ? parseStartedConversation(item.result) : null;
const scheduleBy = (item: TimelineToolExecution) =>
  item.name === CREATE_SCHEDULE_TOOL || item.name === UPDATE_SCHEDULE_TOOL ? parseMadeSchedule(item.result) : null;

/**
 * A step that reads as a row: it went through. One still being written, waiting
 * for the user, turned down or failed stays a step of its thinking block, which
 * already says all of that.
 */
const isTalkStep = (item: ThinkingBlock["items"][number]): item is TimelineToolExecution =>
  item.kind === "tool" &&
  (item.name === MESSAGE_AGENT_TOOL || isSubagentCheck(item.name) || Boolean(startedBy(item) ?? scheduleBy(item))) &&
  item.state === "output-available" &&
  (!item.approval || item.approval.status === "approved") &&
  !stepFailed(item);

// Kept per block: the fold copies a block only when it changes, so an unchanged
// one gives the same parts back and its steps do not render again.
const splitBlocks = new WeakMap<ThinkingBlock, TimelineBlock[]>();

function splitThinking(block: ThinkingBlock): TimelineBlock[] {
  const known = splitBlocks.get(block);
  if (known) return known;
  const parts: TimelineBlock[] = [];
  let open: ThinkingBlock["items"] = [];
  let startedAt = block.startedAt;
  const close = (endedAt: number | undefined) => {
    if (open.length) {
      parts.push({ ...block, id: parts.length ? `${block.id}:${parts.length}` : block.id, items: open, startedAt, endedAt });
    }
    open = [];
  };
  for (const item of block.items) {
    if (!isTalkStep(item)) {
      open.push(item);
      continue;
    }
    close(item.startedAt);
    startedAt = item.endedAt;
    parts.push(
      startedBy(item)
        ? { kind: "started_conversation", id: `started:${item.id}`, tool: item }
        : scheduleBy(item)
          ? { kind: "schedule", id: `schedule:${item.id}`, tool: item }
          : { kind: "agent_talk", id: `talk:${item.id}`, tool: item },
    );
  }
  close(block.endedAt);
  splitBlocks.set(block, parts);
  return parts;
}

// Kept per block, for the same reason as above.
const bareRefs = new WeakMap<TaskRefBlock, TaskRefBlock>();

/** The card of a sub-agent that goes on, without the words it was sent: their own row stands above. */
function withoutWords(block: TaskRefBlock): TaskRefBlock {
  const known = bareRefs.get(block);
  if (known) return known;
  const { description: _shownAbove, ...bare } = block;
  bareRefs.set(block, bare);
  return bare;
}

/** An answer's blocks with those rows taken out of the thinking blocks, in place. */
export function withAgentTalk(blocks: readonly TimelineBlock[]): TimelineBlock[] {
  const written = new Set<unknown>();
  return blocks.flatMap((block): TimelineBlock[] => {
    if (block.kind === "thinking" && block.items.some(isTalkStep)) {
      const parts = splitThinking(block);
      for (const part of parts) {
        if (part.kind === "agent_talk" && part.tool.name === MESSAGE_AGENT_TOOL) {
          written.add(asToolArgs(parseToolArgs(part.tool.argsText))?.to);
        }
      }
      return parts;
    }
    // A conversation from before `message_agent` has no such row, and keeps the words here.
    return block.kind === "task_ref" && block.action === "update" && written.has(block.taskId)
      ? [withoutWords(block)]
      : [block];
  });
}

/** A notice that carries a message: the sub-agent works on, it only wrote something. */
export const isMessageNotice = (notice: TaskNotice | null | undefined): boolean =>
  Boolean(notice) && !["success", "error", "cancelled"].includes(notice!.status);

/** A message's words for its closed line: without the marks of its Markdown, which nothing draws there. */
export const withoutMarks = (text: string): string =>
  text
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(?:#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\*\*|~~|`+/g, "");

type SessionAction = {
  n: number;
  kind: "received" | "thought" | "said" | "tool";
  text: string;
  tool?: string;
  /** What the tool gave back, or its size in an overview; absent while it runs. */
  result?: string;
  failed?: boolean;
};

export type SessionLook = {
  /** What this look shows of what the sub-agent did. */
  actions: SessionAction[];
};

const SESSION_ACTION = /^\[(\d+)\] (received|thought|said|tool)(?:: | (\S+) ?)/;

/** `check_subagent`'s result (`harness/async_tasks/activity.py`): an overview, then numbered actions. */
export function parseSessionLook(result: string | undefined): SessionLook {
  const text = result ?? "";
  const start = text.indexOf("<session>\n");
  const end = text.lastIndexOf("\n</session>");
  const body = start < 0 ? "" : text.slice(start + "<session>\n".length, end > start ? end : undefined);
  const actions: SessionAction[] = [];
  for (const chunk of body.split(/\n(?=\[\d+\] (?:received: |thought: |said: |tool \S))/)) {
    const head = SESSION_ACTION.exec(chunk);
    if (!head) continue;
    const kind = head[2] as SessionAction["kind"];
    const rest = chunk.slice(head[0].length);
    if (kind !== "tool") {
      actions.push({ n: Number(head[1]), kind, text: rest.trim() });
      continue;
    }
    const outcome = /\n {2}(result|error): /.exec(rest);
    actions.push({
      n: Number(head[1]),
      kind,
      tool: head[3],
      text: (outcome ? rest.slice(0, outcome.index) : rest.split("\n  no result")[0]).trim(),
      ...(outcome ? { result: rest.slice(outcome.index + outcome[0].length).trim() } : {}),
      ...(outcome?.[1] === "error" ? { failed: true } : {}),
    });
  }
  return { actions };
}
