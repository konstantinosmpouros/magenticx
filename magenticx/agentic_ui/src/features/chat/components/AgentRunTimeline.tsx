import { useCallback, useMemo, type ReactNode } from "react";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { TaskNoticeRow } from "@/features/chat/components/message_parts/TaskNoticeRow";
import { WorkedRow } from "@/features/chat/components/message_parts/WorkedRow";
import { useRunDuration } from "@/features/chat/hooks/useRunDuration";
import { groupTaskActivity, workedTitle } from "@/features/chat/lib/workedRow";
import { useBackgroundTasksContext } from "@/features/inference";
import { ShimmeringText } from "@/shared/ui/shadcn-io/shimmering-text";
import { cn } from "@/shared/lib/utils";
import type {
  AttachmentOut,
  MessageOut,
  RunTimeline,
  WorkedGroupView,
  WorkedLeg,
} from "@/shared/lib/types";

type AgentRunTimelineProps = {
  timeline: RunTimeline;
  runId: string;
  isStreaming: boolean;
  fallbackThinkingSeconds?: number | null;
  expandedThinking: Record<string, boolean>;
  onToggleThinking: (key: string, next?: boolean) => void;
  className?: string;
  // Threaded down to inline artifact blocks (present_artifact deliverables).
  message?: MessageOut;
  onDownloadAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
  /** Fetches an attachment's bytes (a generated image shown inline). */
  onLoadAttachment?: (attachment: AttachmentOut, message: MessageOut) => Promise<Blob>;
  onPreviewAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
  /** This message heads an answer group (ChatBody's useWorkedGroups). */
  workedGroup?: WorkedGroupView;
  /**
   * This message is a later member of a folded group: its head's row draws its
   * steps, so it draws only what stays outside — the answer after its last
   * step when it is the group's last ("tail"), else its deliverables alone.
   */
  foldedInto?: "middle" | "tail";
};

const NO_TASK_ACTIVITY = { working: false, waiting: false };

// AgentRunTimeline renders the whole body of an assistant message as the
// temporal block sequence the reducer derived from the run's event log:
// collapsible Thinking blocks (thoughts + tool executions + inline HITL
// approvals, ending in the Done sentinel once the run is terminal),
// alternating with markdown content blocks. Sub-agent cards render inline,
// while the run streams and after it settles, with their status; the
// action-bar side panel lists them again.
//
// An answer that did any work opens with its "Worked for 1m 12s" row
// (WorkedRow): the steps fold away inside it and only the answer after the
// last step stays in view. An answer group (an orchestrator's reply plus one
// wake-up per finished background task) has ONE row, drawn by its head: every
// member's steps and text and the task notices between them, in order, with
// the members' worked times summed; only the last member's answer stays out.
// Open while the answer works — a run streams, or a background task it started
// is still going — closed once it settles, unless the user toggled it: its open
// state is kept with the thinking blocks' (`expandedThinking`), under
// `<headId>:worked`, so a wake-up joining the group does not reset it.
export function AgentRunTimeline({
  timeline,
  runId,
  isStreaming,
  fallbackThinkingSeconds,
  expandedThinking,
  onToggleThinking,
  className,
  message,
  onDownloadAttachment,
  onLoadAttachment,
  onPreviewAttachment,
  workedGroup,
  foldedInto,
}: AgentRunTimelineProps) {
  const ownLive = isStreaming && !timeline.terminal;
  const groupMembers = workedGroup?.segments.filter((segment) => segment.kind === "member");
  const legs: WorkedLeg[] = groupMembers
    ? groupMembers.map((member) => ({
        startedAt: member.message.startedAt,
        completedAt: member.message.completedAt,
        timing: member.timeline.timing ?? null,
        live: member.isStreaming && !member.timeline.terminal,
      }))
    : [{ startedAt: message?.startedAt, completedAt: message?.completedAt, timing: timeline.timing, live: ownLive }];
  const durationMs = useRunDuration(legs);

  // Between runs, a background task the answer started keeps it working: the
  // wake-up it brings will join the group. Only for the latest answer — after
  // a new user turn, a wake-up starts a group of its own.
  const tasks = useBackgroundTasksContext()?.tree.tasks;
  const memberIds = workedGroup?.memberIds;
  const latest = workedGroup?.latest ?? false;
  const taskActivity = useMemo(
    () => (latest && memberIds ? groupTaskActivity(tasks, memberIds) : NO_TASK_ACTIVITY),
    [latest, memberIds, tasks],
  );

  const legsWorking = legs.some((leg) => leg.live && leg.timing?.waitingSince == null);
  const legsWaiting = legs.some((leg) => leg.live && leg.timing?.waitingSince != null);
  const live = legs.some((leg) => leg.live) || taskActivity.working;
  const tail = groupMembers?.[groupMembers.length - 1];
  const tailTimeline = tail?.timeline ?? timeline;
  const title = workedTitle({
    live,
    waiting: !legsWorking && (legsWaiting || taskActivity.waiting),
    durationMs,
    status: tailTimeline.terminal ? tailTimeline.terminalStatus : null,
  });
  const workedKey = `${workedGroup?.headId ?? runId}:worked`;
  const workedOpen = expandedThinking[workedKey] ?? live;
  const onWorkedOpenChange = useCallback(
    (next: boolean) => onToggleThinking(workedKey, next),
    [onToggleThinking, workedKey],
  );
  const stepsFrame = (steps: ReactNode) => (
    <WorkedRow title={title} live={live} open={workedOpen} onOpenChange={onWorkedOpenChange}>
      {steps}
    </WorkedRow>
  );

  const sequenceProps = {
    expandedThinking,
    onToggleThinking,
    onDownloadAttachment,
    onLoadAttachment,
    onPreviewAttachment,
  };

  // The head of a folded group: one row for every member, then its own
  // deliverables (its text is a progress note, inside the row).
  if (workedGroup?.folded) {
    return (
      <div className={cn("flex w-full flex-col gap-3", className)}>
        {stepsFrame(
          workedGroup.segments.map((segment) =>
            segment.kind === "notice" ? (
              <TaskNoticeRow key={segment.message.id} message={segment.message} />
            ) : (
              <TimelineSequence
                key={segment.message.id}
                {...sequenceProps}
                timeline={segment.timeline}
                runId={segment.message.id}
                isStreaming={segment.isStreaming}
                fallbackThinkingSeconds={
                  segment.message.id === runId ? fallbackThinkingSeconds : (segment.message.thinkingTime ?? null)
                }
                message={segment.message}
                only="inside"
                whole={!segment.isTail}
              />
            ),
          ),
        )}
        <TimelineSequence
          {...sequenceProps}
          timeline={timeline}
          runId={runId}
          isStreaming={isStreaming}
          fallbackThinkingSeconds={fallbackThinkingSeconds}
          message={message}
          only="outside"
          whole
        />
      </div>
    );
  }

  if (!timeline.blocks.length) {
    if (!isStreaming) return null;
    return (
      <div className={cn("flex w-full", className)}>
        <ShimmeringText
          text="Reasoning..."
          duration={1.1}
          pause={1.4}
          color="hsl(var(--muted-foreground))"
          shimmeringColor="#2b2d36"
          className="text-sm md:text-[15px] font-medium"
        />
      </div>
    );
  }

  return (
    <div className={cn("flex w-full flex-col gap-3", className)}>
      <TimelineSequence
        {...sequenceProps}
        timeline={timeline}
        runId={runId}
        isStreaming={isStreaming}
        fallbackThinkingSeconds={fallbackThinkingSeconds}
        message={message}
        {...(foldedInto
          ? { only: "outside" as const, whole: foldedInto === "middle" }
          : { stepsFrame: (steps: ReactNode[]) => stepsFrame(steps) })}
      />
    </div>
  );
}
