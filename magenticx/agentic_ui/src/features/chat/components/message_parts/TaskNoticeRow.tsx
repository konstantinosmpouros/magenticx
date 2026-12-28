import { useTranslation } from "react-i18next";
import { useBackgroundTasksContext } from "@/features/inference";
import { isMessageNotice } from "@/features/chat/lib/agentTalk";
import { taskNoticeText } from "@/features/chat/lib/taskTreeAdapter";
import type { MessageOut } from "@/shared/lib/types";
import { AgentMessageRow } from "./AgentTalk";
import { TaskMarker } from "./ConversationMarkers";

/**
 * The input row of a run a sub-agent woke (`messages.kind = task_notification`,
 * plan 41 §3.9). It is a `user`-sender row in the tree (the graph input is a
 * HumanMessage) but never the user's words, so it is never a bubble and has no
 * edit, copy or branch controls:
 *
 * - the sub-agent finished: one compact centred line — "✓ researcher finished ·
 *   2m 14s" — that opens its drill-down;
 * - it wrote a message and works on (plan 56): that message, as every other
 *   between agents. A shared conversation does not carry its text: nothing.
 */
export function TaskNoticeRow({ message }: { message: MessageOut }) {
  const { t } = useTranslation("chat");
  const tasks = useBackgroundTasksContext();
  const notice = message.taskNotice;
  if (!notice) {
    return <TaskMarker status="success" text={t("parts.backgroundTaskFinished")} />;
  }
  if (isMessageNotice(notice)) {
    return notice.text ? (
      <AgentMessageRow block={{ sender: "subagent", taskId: notice.taskId, name: notice.name, text: notice.text }} />
    ) : null;
  }
  const known = Boolean(tasks?.tree.tasks[notice.taskId]);
  return (
    <TaskMarker
      status={notice.status}
      text={taskNoticeText(notice)}
      onOpen={tasks && known ? () => tasks.openTask(notice.taskId) : undefined}
    />
  );
}
