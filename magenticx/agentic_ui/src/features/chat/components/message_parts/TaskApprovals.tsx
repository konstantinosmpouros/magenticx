import { useTranslation } from "react-i18next";
import { useMemo } from "react";

import {
  pendingTimelineInterrupts,
  toTitleCase,
  type BackgroundTasksContextValue,
} from "@/features/inference";
import type { AsyncTask, HitlActionDecision } from "@/shared/lib/types";
import { ApprovalCard } from "@/features/chat/components/ApprovalCard";
import { approvalResumeFields } from "@/features/chat/lib/approvalActions";
import { useMcpToolOriginOf } from "@/features/chat/lib/mcpToolOriginContext";

type TaskApprovalsProps = {
  task: AsyncTask;
  tasks: BackgroundTasksContextValue;
};

/**
 * A waiting task's pending approvals, each answerable here in the same card the
 * composer shows for the chat's own run (`ApprovalCard`), inline and naming the
 * sub-agent that asks. The decisions go to the task's own run (`resumeTask`),
 * not the conversation's, one per gated call. Shared by the task drill-down and
 * the agent map's detail view, so the user can decide wherever they are looking
 * at the task. Until the task's events bring the approval in, a placeholder
 * holds its place.
 */
export function TaskApprovals({ task, tasks }: TaskApprovalsProps) {
  const { t } = useTranslation("chat");
  const { tree, resumeTask, isDecisionSent } = tasks;
  // The chat page provides the MCP server lookup; elsewhere tiles stay generic.
  const originOf = useMcpToolOriginOf();
  const timeline = tree.nodes[task.taskId]?.timeline;
  const approvals = useMemo(
    () => (task.status === "waiting" ? pendingTimelineInterrupts(timeline) : []),
    [timeline, task.status],
  );

  if (task.status !== "waiting") return null;
  if (!approvals.length) {
    return (
      <div className="loading-skeleton h-24 rounded-[1.4rem]" aria-label={t("parts.loadingApproval")} />
    );
  }
  const asker = { name: toTitleCase(task.name) ?? t("parts.subagent"), task: task.description.split("\n")[0] || undefined };
  const resume = (approval: (typeof approvals)[number], decisions: HitlActionDecision[], allowForChat = false) =>
    resumeTask(task.taskId, {
      interruptId: approval.id,
      threadId: approval.threadId,
      allowForChat,
      ...approvalResumeFields(decisions),
    });
  return (
    <>
      {approvals.map((approval) => (
        <ApprovalCard
          key={approval.id}
          interrupt={{
            interruptId: approval.id,
            threadId: approval.threadId,
            content: approval.content,
          }}
          asker={asker}
          originOf={originOf}
          sent={isDecisionSent(approval.id)}
          onResolve={(decisions) => resume(approval, decisions)}
          onAllowForChat={(decisions) => resume(approval, decisions, true)}
        />
      ))}
    </>
  );
}
