import { useTranslation } from "react-i18next";
import { useMemo } from "react";
import { CornerDownRight } from "lucide-react";

import { toTitleCase, useBackgroundTasksContext } from "@/features/inference";
import type { TaskRefBlock } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { SubagentCard } from "./SubagentContainer";
import { TaskTreeCards } from "./TaskTreeCards";

/**
 * Where in its answer a run launched a background task (TASK_LAUNCHED, plan
 * 41): the task's card, under a line of its own only when an earlier task was
 * sent more to do. The block itself only says what the launch said;
 * everything live (status, elapsed time, its own sub-agents, Stop, the
 * drill-down) comes from the conversation's task tree, so the card stays live
 * after the run that launched it has ended and the chat has moved on. Before
 * the tree knows the task (or outside a conversation, e.g. a shared view) the
 * card shows the launch alone, with no status — never a guessed one.
 *
 * `drafting`: the launch is still being written (`drawDraft`), so the card
 * fills in with what it says so far.
 */
export function TaskRefBlockView({ block, drafting = false }: { block: TaskRefBlock; drafting?: boolean }) {
  const { t } = useTranslation("chat");
  const tasks = useBackgroundTasksContext();
  const task = tasks?.tree.tasks[block.taskId];
  const roots = useMemo(() => (task ? [task] : []), [task]);
  return (
    <div className={cn("space-y-1.5", drafting && "motion-safe:animate-in motion-safe:fade-in")}>
      {block.action === "update" ? (
        <>
          <p className="flex items-center gap-1.5 px-1 text-xs text-muted-foreground">
            <CornerDownRight className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
            <span className="min-w-0 truncate">{t("parts.taskUpdated")}</span>
          </p>
          {block.description ? (
            // What the task was sent; the card below keeps its original brief.
            <p
              className="ml-5 line-clamp-2 border-l-2 border-border pl-2 text-xs italic text-muted-foreground [overflow-wrap:anywhere]"
              title={block.description}
            >
              {block.description}
            </p>
          ) : null}
        </>
      ) : null}
      {tasks && task ? (
        <TaskTreeCards roots={roots} tasks={tasks} />
      ) : (
        <SubagentCard
          subagent={{
            id: block.taskId,
            label: toTitleCase(block.name) ?? t("cot.subagent"),
            type: block.name,
            description: block.description,
            prompt: block.description,
          }}
          status={null}
          drafting={drafting}
        />
      )}
    </div>
  );
}
