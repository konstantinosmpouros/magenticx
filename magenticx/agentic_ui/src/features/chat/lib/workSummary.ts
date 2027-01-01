/**
 * What a stretch of work did, counted: "3 MCP tools, 2 file edits, 1 web
 * search" (beside its time in the row's title, `workTitle`).
 * Totals only, never a list of tool names. Only steps that went through are
 * counted, in the order their kind first came up. Pure.
 */
import { i18n } from "@/shared/lib/i18n";
import type { ThinkingBlockItem, TimelineToolExecution } from "@/shared/lib/types";

import { isConversationChange, parseConversationChange } from "./conversationTools";
import { isHistoryRead } from "./lookBack";
import { CREATE_SCHEDULE_TOOL, DELETE_SCHEDULE_TOOL, touchedSchedules, UPDATE_SCHEDULE_TOOL } from "./scheduleTools";
import { stepFailed } from "./toolOutcome";
import type { McpToolOriginOf } from "./mcpToolDirectory";
import { asToolArgs, isMcpTool, parseToolArgs, type ToolArgs } from "./toolPresentation";

type WorkKind =
  | "read" | "write" | "edit" | "searchFiles" | "run" | "searchWeb"
  | "start" | "conversation" | "tidy" | "schedule" | "message" | "look" | "remember" | "chart" | "mcp" | "tools";

/**
 * How the tools with words of their own count; any other is one of "N MCP
 * tools" or "N tools". `by`: the argument that says what it was done to, so reading one file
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
  message_agent: { kind: "message" },
  update_async_task: { kind: "message" },
  check_subagent: { kind: "look", by: "task_id" },
  check_session: { kind: "look", by: "task_id" },
  check_async_task: { kind: "look", by: "task_id" },
  remember: { kind: "remember" },
  render_chart: { kind: "chart" },
};

/** The agent's own bookkeeping, and what already stands in the conversation itself (a question, a file shown). */
const NOT_COUNTED = new Set(["write_todos", "list_async_tasks", "list_conversations", "list_schedules", "user_setup", "discover_tools", "load_tools", "look_back", "ask_user", "present_artifact", "start_page", "present_page"]);

const SCHEDULE_CHANGES = new Set([CREATE_SCHEDULE_TOOL, UPDATE_SCHEDULE_TOOL, DELETE_SCHEDULE_TOOL]);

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
  if (NOT_COUNTED.has(item.name) || isHistoryRead(item.name, parseToolArgs(item.argsText))) return;
  if (isConversationChange(item.name)) {
    // One renamed, then pinned, is one conversation tidied.
    parseConversationChange(item.result)?.done.forEach((row) => add(tally, "tidy", row.id));
    return;
  }
  if (SCHEDULE_CHANGES.has(item.name)) {
    touchedSchedules(item.result).forEach((id) => add(tally, "schedule", id));
    return;
  }
  const known = TOOL_KINDS[item.name];
  if (known) {
    const args: ToolArgs | null = known.by ? asToolArgs(parseToolArgs(item.argsText)) : null;
    const what = known.by ? args?.[known.by] : null;
    add(tally, known.kind, typeof what === "string" && what ? what : item.id);
  } else {
    add(tally, isMcpTool(item.name) || originOf?.(item.name) ? "mcp" : "tools", item.id);
  }
}

/**
 * A stretch's steps counted in words. Null when nothing in it counts.
 */
export function workSummary(
  items: readonly ThinkingBlockItem[],
  originOf?: McpToolOriginOf | null,
): string | null {
  const tally: Tally = new Map();
  for (const item of items) {
    if (stepDone(item)) countTool(tally, item, originOf);
    else if (item.kind === "delegation") add(tally, "start", item.taskId);
  }
  return [...tally].map(([kind, what]) => i18n.t(`chat:workSummary.${kind}`, { count: what.size })).join(", ") || null;
}
