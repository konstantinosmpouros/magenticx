/**
 * What a finished stretch of work did, counted: "Read 3 files, ran 2 commands,
 * messaged 2 agents". The title of a chain of thought (`finalCoTTitle`) and the
 * note beside an answer's "Worked for …" row, which also counts the sub-agents
 * drawn between its steps. Only steps that went through are counted, in the
 * order their kind first came up. Pure.
 */
import { i18n } from "@/shared/lib/i18n";
import { isKnownTool } from "@/shared/lib/consts";
import type { ThinkingBlockItem, TimelineBlock, TimelineToolExecution } from "@/shared/lib/types";

import { isConversationChange, parseConversationChange } from "./conversationTools";
import type { McpToolOriginOf } from "./mcpToolDirectory";
import { stepFailed } from "./toolOutcome";
import { asToolArgs, humaniseName, parseToolArgs, type ToolArgs } from "./toolPresentation";

type WorkKind =
  | "read" | "write" | "edit" | "searchFiles" | "run" | "searchWeb"
  | "start" | "conversation" | "tidy" | "message" | "look" | "remember" | "chart" | "tools" | "named";

/**
 * How each of our tools counts. `by`: the argument that says what it was done
 * to, so reading one file twice is one file; without it every call counts.
 */
const TOOL_KINDS: Record<string, { kind: WorkKind; by?: string }> = {
  read_file: { kind: "read", by: "file_path" },
  view_image: { kind: "read", by: "path" },
  write_file: { kind: "write", by: "file_path" },
  edit_file: { kind: "edit", by: "file_path" },
  ls: { kind: "searchFiles" },
  glob: { kind: "searchFiles" },
  grep: { kind: "searchFiles" },
  execute: { kind: "run" },
  web_search: { kind: "searchWeb" },
  start_async_task: { kind: "start" },
  task: { kind: "start" },
  start_conversation: { kind: "conversation" },
  message_agent: { kind: "message", by: "to" },
  update_async_task: { kind: "message", by: "task_id" },
  check_session: { kind: "look", by: "task_id" },
  check_async_task: { kind: "look", by: "task_id" },
  remember: { kind: "remember" },
  render_chart: { kind: "chart" },
};

/** The agent's own bookkeeping, and what already stands in the conversation itself (a question, a file shown). */
const NOT_COUNTED = new Set(["write_todos", "list_async_tasks", "list_conversations", "ask_user", "present_artifact"]);

/** What was touched, by kind; a kind keeps the place it first came up at. */
type Tally = Map<WorkKind, Set<string>>;

const add = (tally: Tally, kind: WorkKind, what: string) => {
  tally.set(kind, (tally.get(kind) ?? new Set<string>()).add(what));
};

/** A tool step that went through: finished, not failed, not turned down. */
export const stepDone = (item: ThinkingBlockItem): item is TimelineToolExecution =>
  item.kind === "tool" &&
  item.state === "output-available" &&
  item.approval?.status !== "rejected" &&
  !stepFailed(item);

function countTool(tally: Tally, item: TimelineToolExecution, originOf?: McpToolOriginOf | null) {
  if (NOT_COUNTED.has(item.name)) return;
  if (isConversationChange(item.name)) {
    // One renamed, then pinned, is one conversation tidied.
    parseConversationChange(item.result)?.done.forEach((row) => add(tally, "tidy", row.id));
    return;
  }
  const known = TOOL_KINDS[item.name];
  if (known) {
    const args: ToolArgs | null = known.by ? asToolArgs(parseToolArgs(item.argsText)) : null;
    const what = known.by ? args?.[known.by] : null;
    add(tally, known.kind, typeof what === "string" && what ? what : item.id);
  } else if (isKnownTool(item.name)) {
    add(tally, "tools", item.name);
  } else {
    // A tool that is not ours is told by its server's name ("used Tavily"), else its own.
    add(tally, "named", originOf?.(item.name)?.serverName ?? humaniseName(item.name));
  }
}

function countItems(tally: Tally, items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null) {
  for (const item of items) {
    if (stepDone(item)) countTool(tally, item, originOf);
    else if (item.kind === "delegation") add(tally, "start", item.taskId);
  }
}

/** The tally in words, as one sentence; null when nothing was counted. */
function inWords(tally: Tally): string | null {
  const parts = [...tally].map(([kind, what]) =>
    kind === "named"
      ? i18n.t("chat:workSummary.named", { names: [...what].join(", ") })
      : i18n.t(`chat:workSummary.${kind}`, { count: what.size }),
  );
  if (!parts.length) return null;
  const text = parts.join(", ");
  // Not the locale's upper case: in Greek it drops the accent ("Εστειλε" for "Έστειλε").
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A thinking block's steps, counted. Null when one thing was done (its own
 * title says more: "Read report.pdf") or only our less common tools ran.
 */
export function stepsSummary(items: readonly ThinkingBlockItem[], originOf?: McpToolOriginOf | null): string | null {
  const tally: Tally = new Map();
  countItems(tally, items, originOf);
  const [only] = tally;
  if (tally.size === 1 && (only[0] === "tools" || only[1].size === 1)) return null;
  return inWords(tally);
}

/** A whole answer's work, counted, with the sub-agents it started; null when it did nothing countable. */
export function answerSummary(blocks: readonly TimelineBlock[], originOf?: McpToolOriginOf | null): string | null {
  const tally: Tally = new Map();
  for (const block of blocks) {
    if (block.kind === "thinking") countItems(tally, block.items, originOf);
    else if (block.kind === "task_ref" && block.action !== "update") add(tally, "start", block.taskId);
    else if (block.kind === "subagent" && !block.parentTaskId) add(tally, "start", block.taskId);
  }
  return inWords(tally);
}
