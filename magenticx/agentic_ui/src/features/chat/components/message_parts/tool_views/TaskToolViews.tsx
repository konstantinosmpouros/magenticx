/**
 * The background-task tools' step bodies (plan 41): `check_async_task` as the
 * task's name with its status shown once (a coloured icon), then its answer;
 * `list_async_tasks` as one tight row per task (icon + name, the status in the
 * icon's label). No filled pills, no panel. Written for this app; the icons and
 * their meanings are the sub-agent cards' (`STATUS_META`).
 */
import { useTranslation } from "react-i18next";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { COMPACT_MARKDOWN } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import type { SubagentRunStatus, TimelineToolExecution } from "@/shared/lib/types";
import { toTitleCase } from "@/features/inference";
import { parseTaskCheck, parseTaskList, undoDoubleEscaping, type ToolArgs } from "@/features/chat/lib/toolPresentation";
import { taskErrorWords } from "@/features/chat/lib/toolOutcome";
import { useTaskName } from "@/features/chat/hooks/useTaskName";
import { STATUS_META } from "../subagentStatus";
import { Expandable, Quiet } from "./FileParts";

/** The colour a status puts on its icon (the icon alone carries it). */
const STATUS_TONE: Record<SubagentRunStatus, string> = {
  pending: "text-muted-foreground",
  running: "text-[hsl(var(--subagent-active))]",
  awaiting_approval: "text-warning",
  waiting_children: "text-[hsl(var(--subagent-active))]",
  waiting_parent: "text-[hsl(var(--subagent-active))]",
  stopping: "text-muted-foreground",
  done: "text-success",
  failed: "text-destructive",
  cancelled: "text-muted-foreground",
};

/** A task as a chip: its coloured status icon and name, the status in words only when it is not done. */
function TaskChip({ name, status, detail }: { name: string; status: SubagentRunStatus; detail?: string }) {
  const meta = STATUS_META[status];
  return (
    <span className="inline-flex items-center gap-1 text-xs text-foreground" title={`${name} · ${meta.label}`}>
      <span className={cn("flex", STATUS_TONE[status])}>{meta.icon}</span>
      <span className="font-medium">{name}</span>
      {status !== "done" ? (
        <span className="text-muted-foreground">
          · {meta.label.toLowerCase()}
          {detail ? `: ${detail}` : ""}
        </span>
      ) : null}
    </span>
  );
}

/** `check_async_task`: the task by name, its status once, then its answer. */
export function CheckView({ tool, args }: { tool: TimelineToolExecution; args: ToolArgs }) {
  const { t } = useTranslation("chat");
  const name = useTaskName(typeof args.task_id === "string" ? args.task_id : "") ?? t("toolViews.theTask");
  const check = parseTaskCheck(tool.result);
  if (!check) return tool.result ? <Quiet>{tool.result}</Quiet> : null;
  return (
    <div className="space-y-1.5">
      <TaskChip name={name} status={check.status} detail={check.error ? taskErrorWords(check.error) : undefined} />
      {check.answer ? (
        <div className="rounded-md bg-muted/30 px-3 py-2">
          <Expandable label={name}>
            <MarkdownRenderer className={COMPACT_MARKDOWN} content={undoDoubleEscaping(check.answer)} />
          </Expandable>
        </div>
      ) : check.note ? (
        <Quiet>{check.note}</Quiet>
      ) : null}
    </div>
  );
}

/** `list_async_tasks`: one tight row per task, sized to its content. */
export function TaskListView({ tool }: { tool: TimelineToolExecution }) {
  const { t } = useTranslation("chat");
  const list = parseTaskList(tool.result);
  if (!list) return tool.result ? <Quiet>{tool.result}</Quiet> : null;
  if (!list.length) return <Quiet>{t("toolViews.noBackgroundTasks")}</Quiet>;
  return (
    <ul className="border-l border-border pl-3">
      {list.map((entry) => {
        const meta = STATUS_META[entry.status];
        const name = toTitleCase(entry.agent) ?? entry.agent;
        return (
          <li key={entry.taskId} className="flex h-6 items-center">
            <span className="inline-flex min-w-0 items-center gap-2 text-xs" title={`${name} · ${meta.label}`}>
              <span role="img" aria-label={meta.label} className={cn("flex shrink-0", STATUS_TONE[entry.status])}>
                {meta.icon}
              </span>
              <span className="min-w-0 truncate font-medium text-foreground">{name}</span>
            </span>
          </li>
        );
      })}
    </ul>
  );
}
