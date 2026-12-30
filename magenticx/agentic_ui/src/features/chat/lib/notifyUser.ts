/**
 * The agent's `notify_user` calls: a notification on the person's own phone
 * while it works (`harness/tools/notify_user/tool.py`). Pure.
 */
import type { RunTimeline } from "@/shared/lib/types";

export const NOTIFY_USER_TOOL = "notify_user";

/** Whether a call's result says that nothing was sent (no phone, switched off, the limit). */
export const wasNotSent = (result: string | undefined): boolean => /^Not sent:/.test(result?.trim() ?? "");

/**
 * What the running answer's notifications add to the news of an open chat
 * (`useSeenOnScreen`): each call when it appears and again when it has its
 * result, because only then is the bridge sure to have it waiting to be sent.
 */
export function notificationNews(timeline: RunTimeline | null | undefined): string[] {
  return (timeline?.blocks ?? []).flatMap((block) =>
    block.kind === "thinking"
      ? block.items.flatMap((item) =>
          item.kind === "tool" && item.name === NOTIFY_USER_TOOL ? [`${item.id}:${item.result === undefined ? 0 : 1}`] : [],
        )
      : [],
  );
}
