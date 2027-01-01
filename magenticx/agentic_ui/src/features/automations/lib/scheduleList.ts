/**
 * The person's schedules: one list in the workspace store, which the sidebar,
 * a schedule's page, the chat's side panel and Automations all show. It is
 * read once; from then on the live frames change it (`useLiveSidebar`), and it
 * is read again when frames may have been missed.
 */
import { listScheduledTasks } from "@/shared/lib/api";
import type { ScheduledTask } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/**
 * The list as just read, over the one on screen. What changed here while the
 * read was on its way (a frame, an edit) is newer than the read and stays. A
 * schedule that says nothing new keeps its object, so nothing re-renders for it.
 */
export function mergeReadSchedules(
  held: ScheduledTask[] | null,
  read: ScheduledTask[],
  before: ScheduledTask[] | null,
): ScheduledTask[] {
  if (!held) return read;
  const mine = new Map(held.map((task) => [task.id, task]));
  const atStart = new Map((before ?? []).map((task) => [task.id, task]));
  const readIds = new Set(read.map((task) => task.id));
  const merged = [
    ...held.filter((task) => !readIds.has(task.id) && !atStart.has(task.id)),
    ...read.flatMap((task) => {
      const here = mine.get(task.id);
      // Deleted here meanwhile.
      if (!here) return atStart.has(task.id) ? [] : [task];
      const changedHere = here !== atStart.get(task.id);
      return [changedHere || JSON.stringify(here) === JSON.stringify(task) ? here : task];
    }),
  ];
  return merged.length === held.length && merged.every((task, i) => task === held[i]) ? held : merged;
}

/** How many reads have begun: the number of each, kept in the store once it came in. */
let readsBegun = 0;

/** The number of the next read: the first that can know of something that happened by now. */
export const nextRead = (): number => readsBegun + 1;

/** Read them again. Rejects when it failed; what is on screen stays. */
export async function readSchedules(userId: string): Promise<void> {
  const number = ++readsBegun;
  const before = useWorkspaceStore.getState().scheduledTasks;
  const read = await listScheduledTasks(userId);
  useWorkspaceStore.setState((state) =>
    // The account may have been switched meanwhile.
    state.userId === userId
      ? {
          scheduledTasks: mergeReadSchedules(state.scheduledTasks, read, before),
          schedulesRead: Math.max(state.schedulesRead, number),
        }
      : state,
  );
}

/** A schedule as it now is; a new one goes on top. */
export function putSchedule(task: ScheduledTask): void {
  useWorkspaceStore.getState().setScheduledTasks((held) => {
    if (!held) return held;
    return held.some((one) => one.id === task.id)
      ? held.map((one) => (one.id === task.id ? task : one))
      : [task, ...held];
  });
}

/** One schedule in place of another, only while this screen still shows that one: a frame that came since is newer. */
export function replaceSchedule(shown: ScheduledTask, next: ScheduledTask): void {
  useWorkspaceStore
    .getState()
    .setScheduledTasks((held) => held && held.map((task) => (task === shown ? next : task)));
}

/** A deleted schedule leaves, and the chats it made are ordinary ones from now on. */
export function dropSchedule(taskId: string): void {
  const { setScheduledTasks, setConversations, setCurrentConversation } = useWorkspaceStore.getState();
  setScheduledTasks((held) => held && held.filter((task) => task.id !== taskId));
  setConversations((rows) =>
    rows.some((row) => row.scheduledTaskId === taskId)
      ? rows.map((row) => (row.scheduledTaskId === taskId ? { ...row, scheduledTaskId: null } : row))
      : rows,
  );
  setCurrentConversation((open) => (open?.scheduledTaskId === taskId ? { ...open, scheduledTaskId: null } : open));
}
