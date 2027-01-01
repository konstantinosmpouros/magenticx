import { useTranslation } from "react-i18next";
import { useMemo } from "react";

import { rootTasksForMessage, useBackgroundTasksContext } from "@/features/inference";
import type { MessageOut, RunTimeline } from "@/shared/lib/types";
import { TaskTreeCards } from "./TaskTreeCards";

type MessageTaskTreeProps = {
  message: MessageOut;
  /** The answer's timeline: tasks it already shows at their launch point are skipped. */
  timeline: RunTimeline | null;
};

/**
 * The background tasks an AI message started (plan 41 §3.9: the tree stays on
 * the message that spawned it, live, after the chat has moved on). A task the
 * answer's own events announced is drawn at that point by its "Started task"
 * block; this lists the rest — a launch whose event the answer does not carry —
 * so no root task of the message goes undrawn.
 */
export function MessageTaskTree({ message, timeline }: MessageTaskTreeProps) {
  const { t } = useTranslation("chat");
  const tasks = useBackgroundTasksContext();
  const referenced = useMemo(() => {
    const ids = new Set<string>();
    for (const block of timeline?.blocks ?? []) {
      if (block.kind === "task_ref") ids.add(block.taskId);
    }
    return ids;
  }, [timeline]);
  // A start still drawn from its draft: its task runs a moment before the answer
  // is told, and would stand here a second time meanwhile. The newest are those.
  const starting = timeline?.drafts?.filter((draft) => draft.tool === "start_async_task").length ?? 0;
  const roots = useMemo(() => {
    if (!tasks) return [];
    const rest = rootTasksForMessage(tasks.tree, message.id).filter((task) => !referenced.has(task.taskId));
    return rest.slice(0, Math.max(0, rest.length - starting));
  }, [message.id, referenced, starting, tasks]);
  if (!tasks || !roots.length) return null;
  return (
    <section aria-label={t("parts.backgroundTasks")} className="!mt-[var(--answer-gap)] space-y-1.5">
      <p className="px-1 text-xs text-muted-foreground">{t("parts.backgroundTasks")}</p>
      <TaskTreeCards roots={roots} tasks={tasks} />
    </section>
  );
}
