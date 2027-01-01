/**
 * The body of a tool step in the chain of thought: each tool in the form its
 * content naturally takes — file chips for a listing, the file a write wrote
 * (rendered by type), a diff for an edit, the brief a sub-agent was handed,
 * rows or text for an MCP server's result.
 *
 * Three rules hold for every tool, known or not:
 *  - never a box of raw JSON: no parameters / result panes, no partial JSON
 *    while arguments stream, no generic result box;
 *  - a failure keeps that tool's own view; the step adds one human line for
 *    it (`tool_views/StepErrorLine`, drawn by the step under its row);
 *  - anything that expands animates its height.
 *
 * Parsing lives in `lib/toolPresentation.ts` and `lib/toolOutcome.ts`; the
 * views in `tool_views/`. `execute` is not drawn here: its step is the command
 * panel (`tool_views/ExecutePanel`). This file only decides what to draw.
 */
import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { File } from "lucide-react";

import { ToolOutput } from "@/shared/ui/ai-elements/tool";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { COMPACT_MARKDOWN } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import { NOTIFY_USER_TOOL } from "@/features/chat/lib/notifyUser";
import { isHistoryRead, LOOK_BACK_TOOL } from "@/features/chat/lib/lookBack";
import { DISCOVER_TOOLS } from "@/features/chat/lib/onDemandTools";
import type { TimelineToolExecution } from "@/shared/lib/types";
import { ScrollClip } from "@/features/chat/components/ScrollClip";
import {
  ARCHIVE_CONVERSATIONS_TOOL,
  LIST_CONVERSATIONS_TOOL,
  PIN_CONVERSATIONS_TOOL,
  RENAME_CONVERSATIONS_TOOL,
  START_CONVERSATION_TOOL,
} from "@/features/chat/lib/conversationTools";
import {
  CREATE_SCHEDULE_TOOL,
  DELETE_SCHEDULE_TOOL,
  LIST_SCHEDULES_TOOL,
  UPDATE_SCHEDULE_TOOL,
} from "@/features/chat/lib/scheduleTools";
import {
  asToolArgs,
  isCommentTool,
  LIST_COMMENTS_TOOL,
  parsePastChats,
  REVIEW_SUGGESTIONS_TOOL,
  type ToolArgs,
  toolTitle,
  undoDoubleEscaping,
} from "@/features/chat/lib/toolPresentation";
import {
  CommentListingView,
  CommentToolArgsView,
  CommentToolResultView,
  SuggestionReviewResultView,
} from "./CommentToolViews";
import { ConversationChangeView, ConversationListView } from "./tool_views/ConversationToolViews";
import { ScheduleAskedView, ScheduleDeleteView, ScheduleListView } from "./tool_views/ScheduleToolViews";
import { ResultImageTiles } from "./ResultImageTiles";
import { SourceCards } from "./SourceCards";
import { DiffView, GrepView, ListView, StreamingWrite, WriteView } from "./tool_views/FileToolViews";
import { Quiet } from "./tool_views/FileParts";
import { ArgRows, McpArgNote, ReadableResult } from "./tool_views/GenericToolViews";
import { LookBackView } from "./tool_views/LookBackView";
import { FoundSourcesView } from "./tool_views/OnDemandToolViews";
import { CheckView, TaskListView } from "./tool_views/TaskToolViews";

const text = (args: ToolArgs, key: string): string => (typeof args[key] === "string" ? (args[key] as string) : "");

const PANE = "min-w-0 rounded-md bg-muted/40 px-3 py-2 text-foreground";

/** Prose the model wrote (a brief, a memory, instructions), rendered small. */
const Prose = ({ content, label }: { content: string; label: string }) => (
  <div className="min-w-0 overflow-hidden rounded-md bg-muted/40 text-foreground">
    <ScrollClip label={label}>
      <MarkdownRenderer className={cn(COMPACT_MARKDOWN, "px-3 py-2")} content={undoDoubleEscaping(content)} />
    </ScrollClip>
  </div>
);

/** `remember`: the one-line summary, then what was stored. */
const MemoryView = ({ args, label }: { args: ToolArgs; label: string }) => (
  <div className="space-y-1.5">
    {text(args, "summary") ? <Quiet>{undoDoubleEscaping(text(args, "summary"))}</Quiet> : null}
    {text(args, "content") ? <Prose label={label} content={text(args, "content")} /> : null}
  </div>
);

/** `create_skill`: when it is used, its instructions, its extra files. */
const SkillView = ({ args, label }: { args: ToolArgs; label: string }) => {
  const files = Array.isArray(args.files)
    ? args.files
        .map((file) => asToolArgs(file))
        .filter((file): file is ToolArgs => file !== null)
        .map((file) => text(file, "path"))
        .filter(Boolean)
    : [];
  return (
    <div className="space-y-1.5">
      {text(args, "description") ? <Quiet>{text(args, "description")}</Quiet> : null}
      {text(args, "instructions") ? <Prose label={label} content={text(args, "instructions")} /> : null}
      {files.length ? (
        <ul className="flex flex-wrap gap-1.5">
          {files.map((path) => (
            <li
              key={path}
              className="inline-flex h-7 items-center gap-1.5 rounded-md border border-border/60 bg-muted/30 px-2 text-xs"
            >
              <File aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
              {path}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
};

/** `search_past_conversations`: each hit's conversation and words; anything else as a quiet note. */
const PastChatsView = ({ tool }: { tool: TimelineToolExecution }) => {
  const { t } = useTranslation("chat");
  const hits = parsePastChats(tool.result);
  if (!hits) return tool.result ? <Quiet>{tool.result}</Quiet> : null;
  if (!hits.length) return <Quiet>{t("parts.noPastMessages")}</Quiet>;
  return (
    <ul className={cn(PANE, "space-y-2 text-xs")}>
      {hits.map((hit, index) => (
        <li key={`${hit.header}-${index}`} className="min-w-0">
          <p className="truncate text-muted-foreground">{hit.header}</p>
          <p className="line-clamp-3 break-words">{hit.snippet}</p>
        </li>
      ))}
    </ul>
  );
};

/** Placeholder bars while a call's arguments are still arriving. */
const Preparing = () => {
  const { t } = useTranslation("chat");
  return (
    <div className="space-y-1.5" aria-label={t("parts.preparingCall")}>
      {[46, 30].map((width) => (
        <div key={width} className="loading-skeleton h-2.5 rounded" style={{ width: `${width}%` }} />
      ))}
    </div>
  );
};

type ToolStepBodyProps = {
  tool: TimelineToolExecution;
  args: unknown;
  /** While the arguments stream: the string values written so far (`partialToolArgs`). */
  liveArgs?: Readonly<Record<string, string>> | null;
  /** The step is an MCP server's tool (its title names the server). */
  isMcp: boolean;
  /** The row already shows a note built from the arguments (a query, a page). */
  hasMeta: boolean;
};

/** What a tool step shows when it is opened. Null when there is nothing to add to its row. */
export function ToolStepBody({ tool, args: rawArgs, liveArgs, isMcp, hasMeta }: ToolStepBodyProps) {
  const args = asToolArgs(rawArgs);
  const failed = tool.state === "output-error";
  /** What a part of it that scrolls is called. */
  const label = toolTitle(tool.name, rawArgs);

  // Canvas comments read as comments (even while streaming), their refusals in their own words.
  if (isCommentTool(tool.name)) {
    return (
      <div className="space-y-2">
        <CommentToolArgsView tool={tool} args={rawArgs} />
        <CommentToolResultView tool={tool} args={rawArgs} />
      </div>
    );
  }
  if (tool.name === LIST_COMMENTS_TOOL) return <CommentListingView tool={tool} />;
  if (tool.name === REVIEW_SUGGESTIONS_TOOL) return <SuggestionReviewResultView tool={tool} args={rawArgs} />;
  // Arguments still arriving: the tool's view fills in as they are written.
  if (liveArgs) {
    if (tool.name === "write_file") return <StreamingWrite argsText={tool.argsText} />;
    const live = liveArgs;
    if (tool.name === "edit_file" && live.file_path) return <DiffView args={live} live />;
    if (isMcp && Object.keys(live).length) {
      return (
        <div className="space-y-2">
          <McpArgNote args={live} skipMeta={false} />
        </div>
      );
    }
    return <Preparing />;
  }
  const a = args ?? {};
  // A look into the kept history, from before `look_back`: its row says it all.
  if (isHistoryRead(tool.name, a)) return null;

  let body: ReactNode;
  switch (tool.name) {
    // A read is told by its title; there is nothing to open.
    case "read_file":
    case "user_guide":
    case "forget":
    case "cancel_async_task":
    case "check_subagent":
    case "check_session":
      return null;
    case "ls":
    case "glob":
      body = failed ? null : <ListView tool={tool} args={a} />;
      break;
    case "grep":
      body = failed ? null : <GrepView tool={tool} args={a} />;
      break;
    // A write and an edit keep their view when they fail: the error line says why.
    case "write_file":
      body = <WriteView args={a} />;
      break;
    case "edit_file":
      body = <DiffView args={a} />;
      break;
    // The image alone (the result's image blocks).
    case "view_image":
      body = failed || !tool.result ? null : <ToolOutput output={tool.result} bare />;
      break;
    case "remember":
      body = <MemoryView args={a} label={label} />;
      break;
    case "create_skill":
      body = <SkillView args={a} label={label} />;
      break;
    // A launch or a follow-up shows as a step only when it failed: the brief it carried.
    case "start_async_task":
      body = text(a, "description") ? <Prose label={label} content={text(a, "description")} /> : null;
      break;
    case "message_agent":
    case "update_async_task":
      body = text(a, "message") ? <Prose label={label} content={text(a, "message")} /> : null;
      break;
    case "check_async_task":
      body = failed ? null : <CheckView tool={tool} args={a} />;
      break;
    case "list_async_tasks":
      body = failed ? null : <TaskListView tool={tool} />;
      break;
    // One that went through is a row of the conversation; here, waiting, refused or failed: its message.
    case START_CONVERSATION_TOOL:
      body = text(a, "message") ? <Prose label={label} content={text(a, "message")} /> : null;
      break;
    case RENAME_CONVERSATIONS_TOOL:
    case PIN_CONVERSATIONS_TOOL:
    case ARCHIVE_CONVERSATIONS_TOOL:
      body = <ConversationChangeView tool={tool} args={a} />;
      break;
    case LIST_CONVERSATIONS_TOOL:
      body = failed ? null : <ConversationListView tool={tool} />;
      break;
    // One that went through is a card of the conversation; here, waiting, refused or failed.
    case CREATE_SCHEDULE_TOOL:
    case UPDATE_SCHEDULE_TOOL:
      body = a ? <ScheduleAskedView tool={tool} args={a} /> : null;
      break;
    case DELETE_SCHEDULE_TOOL:
      body = a ? <ScheduleDeleteView tool={tool} args={a} /> : null;
      break;
    case LIST_SCHEDULES_TOOL:
      body = failed ? null : <ScheduleListView tool={tool} />;
      break;
    // What the phone shows. Its result is the agent's; the row says when nothing was sent.
    case NOTIFY_USER_TOOL:
      body = text(a, "message") ? <Prose label={label} content={text(a, "message")} /> : null;
      break;
    // Written as short Markdown lists: what the agent saw of the user's own things.
    case "user_setup":
      body = failed || !tool.result ? null : <Prose label={label} content={tool.result} />;
      break;
    case DISCOVER_TOOLS:
      body = <FoundSourcesView result={tool.result} />;
      break;
    case LOOK_BACK_TOOL:
      body = failed ? null : <LookBackView result={tool.result} />;
      break;
    case "search_past_conversations":
      body = failed ? null : <PastChatsView tool={tool} />;
      break;
    default: {
      // An MCP server's tool, or any tool with no view of its own: its
      // arguments as a short note or rows, its pages as source cards (plan 42),
      // else its result as rows, a tree, images or text.
      const sources = tool.sources?.length && !failed ? <SourceCards sources={tool.sources} /> : null;
      const images = !failed && tool.resultImages?.length ? <ResultImageTiles images={tool.resultImages} /> : null;
      const argsView = isMcp ? <McpArgNote args={args} skipMeta={hasMeta} /> : <ArgRows args={args} />;
      const result = sources ?? (failed || !tool.result?.trim() ? null : <ReadableResult tool={tool} />);
      // Nothing to add to the row (a call with no arguments and no result): no empty box.
      const hasArgs = Boolean(args && Object.values(args).some((value) => value !== null && value !== undefined && value !== ""));
      body = hasArgs || result || images ? (
        <>
          {argsView}
          {result}
          {images}
        </>
      ) : null;
    }
  }
  return body ? <div className="space-y-2">{body}</div> : null;
}
