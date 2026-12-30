import { useMemo } from "react";
import { settledTimeline, useBackgroundTasksContext } from "@/features/inference";
import type { AnswerGroupPlace } from "@/features/chat/lib/answerGroups";
import { groupHasRunningTask } from "@/features/chat/lib/workedRow";
import type { MessageOut, RunTimeline } from "@/shared/lib/types";

/** One message of the answer, with the timeline it renders from, live or from its settled log. */
export type WorkingAnswerMember = { messageId: string; timeline: RunTimeline };

/**
 * The answer that is still being worked on (ChatBody), if any: one of its
 * messages streams, or a background task one of them started has not settled,
 * which only the conversation's last answer can still go on with. Its plan
 * stands at the foot of the chat meanwhile (`workingPlan`).
 */
export function useWorkingAnswer({
  messages,
  places,
  streamingMessageId,
  liveTimeline,
  isStreaming,
}: {
  messages: readonly MessageOut[];
  places: ReadonlyMap<string, AnswerGroupPlace>;
  streamingMessageId: string | null;
  liveTimeline: RunTimeline | null;
  isStreaming: boolean;
}): WorkingAnswerMember[] | null {
  const tasks = useBackgroundTasksContext()?.tree.tasks;
  return useMemo(() => {
    const last = messages.filter((message) => message.kind !== "task_notification").at(-1);
    const latest = last ? places.get(last.id)?.group : undefined;
    const streaming = isStreaming && streamingMessageId ? places.get(streamingMessageId)?.group : undefined;
    const timelineOf = (message: MessageOut) =>
      isStreaming && message.id === streamingMessageId && liveTimeline ? liveTimeline : settledTimeline(message);
    const streams = streaming?.members.some(
      (member) => member.id === streamingMessageId && !timelineOf(member).terminal,
    );
    const group = streams
      ? streaming
      : latest && groupHasRunningTask(tasks, latest.members.map((member) => member.id))
        ? latest
        : undefined;
    if (!group) return null;
    return group.members.map((member) => ({ messageId: member.id, timeline: timelineOf(member) }));
  }, [messages, places, streamingMessageId, liveTimeline, isStreaming, tasks]);
}
