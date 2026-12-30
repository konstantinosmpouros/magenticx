import { useBackgroundTasksContext } from "@/features/inference";
import type { TaskSettledBlock } from "@/shared/lib/types";
import { AgentReportRow } from "./AgentTalk";

/**
 * "Received report from Researcher" inside an answer: a background task's result
 * was pulled into this run while it was busy, instead of waking the orchestrator
 * with a run of its own (TASK_SETTLED_INLINE, plan 41 §3.9). Persisted with the
 * run's events, so the moment the report arrived survives a reload.
 *
 * Only for a sub-agent the orchestrator itself started: one that another
 * sub-agent started wakes that one, and its card already says it is done.
 */
export function TaskSettledMarker({ block }: { block: TaskSettledBlock }) {
  const task = useBackgroundTasksContext()?.tree.tasks[block.taskId];
  if (task?.parentTaskId) return null;
  return <AgentReportRow taskId={block.taskId} name={block.name} status={block.status} text={block.text} />;
}
