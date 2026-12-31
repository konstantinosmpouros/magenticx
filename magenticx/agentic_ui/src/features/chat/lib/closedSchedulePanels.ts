/**
 * The schedules whose chats open without the side panel: the user closed it
 * there. Kept for the session, in this tab, and only per schedule: another
 * schedule's chat still opens with it.
 */
const STORAGE_KEY = "magenticx:schedule-panel-closed";

/** What holds where the storage is blocked. */
let closed: string[] = [];

function read(): string[] {
  try {
    const stored: unknown = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return closed;
  }
}

export const isSchedulePanelClosed = (scheduleId: string): boolean => read().includes(scheduleId);

export function setSchedulePanelClosed(scheduleId: string, isClosed: boolean): void {
  closed = [...read().filter((id) => id !== scheduleId), ...(isClosed ? [scheduleId] : [])];
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(closed));
  } catch {
    // Blocked or full: the list above holds until the page is left.
  }
}
