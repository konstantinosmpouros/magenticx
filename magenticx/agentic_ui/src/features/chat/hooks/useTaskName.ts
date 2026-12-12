import { toTitleCase, useBackgroundTasksContext } from "@/features/inference";

/**
 * The name a background task's id stands for ("Researcher"), from the
 * conversation's task tree, so a step about a task can name it ("Checked
 * Researcher") instead of showing its id. Null where the tree does not know
 * the task (a shared view, a task from another conversation) or no id is given.
 */
export function useTaskName(taskId: string): string | null {
  const tasks = useBackgroundTasksContext();
  const task = taskId ? tasks?.tree.tasks[taskId] : undefined;
  return task ? (toTitleCase(task.name) ?? task.name) : null;
}
