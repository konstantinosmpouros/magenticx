/**
 * What the steps about the user's schedules open to: what a create or a change
 * asked for (one that went through is a card of the conversation), which were
 * deleted and which were left alone, and the ones a list found.
 */
import { useTranslation } from "react-i18next";

import {
  askedTimes,
  namedSchedules,
  parseDeletedSchedules,
  parseScheduleList,
  scheduleFields,
  scheduleWords,
} from "@/features/chat/lib/scheduleTools";
import type { ToolArgs } from "@/features/chat/lib/toolPresentation";
import type { TimelineToolExecution } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

const LIST = "scrollbar-muted max-h-60 space-y-1 overflow-y-auto border-l border-border pl-3 text-[13px] leading-5";

/** A create or a change that waits, was refused or failed: what it would set. */
export function ScheduleAskedView({ tool, args }: { tool: TimelineToolExecution; args: ToolArgs }) {
  const { t } = useTranslation("chat");
  const times = askedTimes(args);
  const rows = [...(times ? [{ label: t("scheduleTools.when"), value: times }] : []), ...scheduleFields(tool.name, args)];
  if (!rows.length) return null;
  return (
    <dl className={`${LIST} grid grid-cols-[auto_1fr] gap-x-4`}>
      {rows.map((row) => (
        <div key={row.label} className="contents">
          <dt className="text-muted-foreground">{row.label}</dt>
          <dd className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">{row.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A delete: before it ran, the schedules it names. */
export function ScheduleDeleteView({ tool, args }: { tool: TimelineToolExecution; args: ToolArgs }) {
  const { t } = useTranslation("chat");
  const outcome = parseDeletedSchedules(tool.result);
  const done = outcome ? outcome.done : namedSchedules(args);
  return (
    <div className="space-y-2">
      {done.length ? (
        <ul className={LIST}>
          {done.map((row) => (
            <li key={row.id}>{row.title}</li>
          ))}
        </ul>
      ) : null}
      {outcome?.skipped.length ? (
        <div className="space-y-1">
          <p className="text-xs text-muted-foreground">{t("conversationTools.skipped")}</p>
          <ul className={LIST}>
            {outcome.skipped.map((row) => (
              <li key={row.id}>
                {row.title} <span className="text-muted-foreground">· {row.reason}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

/** `list_schedules`: titles and times, the times as they are now; anything else as it came. */
export function ScheduleListView({ tool }: { tool: TimelineToolExecution }) {
  const schedules = useWorkspaceStore((s) => s.scheduledTasks);
  const rows = parseScheduleList(tool.result);
  if (!rows) return tool.result ? <p className="text-xs text-muted-foreground">{tool.result}</p> : null;
  if (!rows.length) return null;
  return (
    <ul className={LIST}>
      {rows.map((row) => {
        const schedule = schedules?.find((task) => task.id === row.id);
        return (
          <li key={row.id} className="flex min-w-0 items-baseline justify-between gap-3">
            <span className="truncate">{row.title}</span>
            {schedule ? <span className="shrink-0 text-xs text-muted-foreground">{scheduleWords(schedule)}</span> : null}
          </li>
        );
      })}
    </ul>
  );
}
