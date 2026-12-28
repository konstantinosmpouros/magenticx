/**
 * The talk between agents one step apart (plan 56), as the conversation shows
 * it: which tool steps leave the chain of thought to become rows of their own
 * (a message sent, a look into a session), and what a look found, read from
 * the tool's plain text. A conversation the agent started (plan 57) leaves it the
 * same way. Pure; the rows are `message_parts/AgentTalk.tsx` and
 * `message_parts/StartedConversationRow.tsx`.
 */
import { asToolArgs, parseToolArgs } from "@/features/chat/lib/toolPresentation";
import type {
  TaskNotice, TaskRefBlock, TimelineBlock, TimelineToolExecution, ThinkingBlock,
} from "@/shared/lib/types";

import { parseStartedConversation, START_CONVERSATION_TOOL } from "./conversationTools";
import { stepFailed } from "./toolOutcome";

export const MESSAGE_AGENT_TOOL = "message_agent";
export const CHECK_SESSION_TOOL = "check_session";

const startedBy = (item: TimelineToolExecution) =>
  item.name === START_CONVERSATION_TOOL ? parseStartedConversation(item.result) : null;

/**
 * A step that reads as a row: it went through. One still being written, waiting
 * for the user, turned down or failed stays a step of its thinking block, which
 * already says all of that.
 */
const isTalkStep = (item: ThinkingBlock["items"][number]): item is TimelineToolExecution =>
  item.kind === "tool" &&
  (item.name === MESSAGE_AGENT_TOOL || item.name === CHECK_SESSION_TOOL || Boolean(startedBy(item))) &&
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

type SessionStep = {
  n: number;
  kind: "received" | "said" | "tool";
  text: string;
  tool?: string;
  /** What the tool gave back; absent while it runs. */
  result?: string;
  failed?: boolean;
};

export type SessionLook = {
  /** How many steps the session has in all. */
  total: number | null;
  /** The ones this look shows. */
  steps: SessionStep[];
};

const SESSION_STEP = /^\[(\d+)\] (received|said|tool)(?:: | (\S+) ?)/;

/** `check_session`'s result (`harness/async_tasks/activity.py`): an overview, then numbered steps. */
export function parseSessionLook(result: string | undefined): SessionLook {
  const text = result ?? "";
  const total = /\b(\d+) steps so far/.exec(text);
  const start = text.indexOf("<session>\n");
  const end = text.lastIndexOf("\n</session>");
  const body = start < 0 ? "" : text.slice(start + "<session>\n".length, end > start ? end : undefined);
  const steps: SessionStep[] = [];
  for (const chunk of body.split(/\n(?=\[\d+\] (?:received: |said: |tool \S))/)) {
    const head = SESSION_STEP.exec(chunk);
    if (!head) continue;
    const kind = head[2] as SessionStep["kind"];
    const rest = chunk.slice(head[0].length);
    if (kind !== "tool") {
      steps.push({ n: Number(head[1]), kind, text: rest.trim() });
      continue;
    }
    const outcome = /\n {2}(result|error): /.exec(rest);
    steps.push({
      n: Number(head[1]),
      kind,
      tool: head[3],
      text: (outcome ? rest.slice(0, outcome.index) : rest.split("\n  no result")[0]).trim(),
      ...(outcome ? { result: rest.slice(outcome.index + outcome[0].length).trim() } : {}),
      ...(outcome?.[1] === "error" ? { failed: true } : {}),
    });
  }
  return { total: total ? Number(total[1]) : null, steps };
}
