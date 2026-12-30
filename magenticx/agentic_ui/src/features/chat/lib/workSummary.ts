/**
 * What a finished chain of thought did, counted: "Read 3 files, ran 2 commands,
 * used 2 tools" (its title, `finalCoTTitle`). Totals only, never a list of tool
 * names. Only steps that went through are counted, in the order their kind
 * first came up. Pure.
 */
import { i18n } from "@/shared/lib/i18n";
import type { ThinkingBlockItem, TimelineToolExecution } from "@/shared/lib/types";

import { isConversationChange, parseConversationChange } from "./conversationTools";
import { stepFailed } from "./toolOutcome";
import { asToolArgs, parseToolArgs, type ToolArgs } from "./toolPresentation";

type WorkKind =
  | "read" | "write" | "edit" | "searchFiles" | "run" | "searchWeb"
  | "start" | "conversation" | "tidy" | "message" | "look" | "remember" | "chart" | "tools";

/**
 * How the tools with words of their own count; any other is one of "used N
 * tools". `by`: the argument that says what it was done to, so reading one file
 * twice is one file; without it every call counts.
 */
const TOOL_KINDS: Record<string, { kind: WorkKind; by?: string }> = {
  read_file: { kind: "read", by: "file_path" },
  user_guide: { kind: "read", by: "page" },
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
  check_subagent: { kind: "look", by: "task_id" },
  check_session: { kind: "look", by: "task_id" },
  check_async_task: { kind: "look", by: "task_id" },
  remember: { kind: "remember" },
  render_chart: { kind: "chart" },
};

/** The agent's own bookkeeping, and what already stands in the conversation itself (a question, a file shown). */
const NOT_COUNTED = new Set(["write_todos", "list_async_tasks", "list_conversations", "user_setup", "discover_tools", "load_tools", "ask_user", "present_artifact"]);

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

function countTool(tally: Tally, item: TimelineToolExecution) {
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
  } else {
    add(tally, "tools", item.id);
  }
}

/** The counts as one line, its first letter raised. */
const inWords = (counted: readonly [WorkKind, number][]): string => {
  const text = counted.map(([kind, count]) => i18n.t(`chat:workSummary.${kind}`, { count })).join(", ");
  // Not the locale's upper case: in Greek it drops the accent ("Εστειλε" for "Έστειλε").
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** The title of one call to a tool with no words of its own: "Used 1 tool". */
export const oneToolUsed = (): string => inWords([["tools", 1]]);

/**
 * A thinking block's steps, counted. Null when one thing was done: its own
 * title says more ("Read report.pdf").
 */
export function stepsSummary(items: readonly ThinkingBlockItem[]): string | null {
  const tally: Tally = new Map();
  for (const item of items) {
    if (stepDone(item)) countTool(tally, item);
    else if (item.kind === "delegation") add(tally, "start", item.taskId);
  }
  const counted = [...tally].map(([kind, what]): [WorkKind, number] => [kind, what.size]);
  if (!counted.length || (counted.length === 1 && counted[0][1] === 1)) return null;
  return inWords(counted);
}
