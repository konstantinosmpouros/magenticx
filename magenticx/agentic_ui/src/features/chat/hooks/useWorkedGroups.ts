import { useMemo, useRef } from "react";
import { settledTimeline } from "@/features/inference";
import { workedGroupLayout, type AnswerGroupPlace } from "@/features/chat/lib/answerGroups";
import { hasRowContent } from "@/features/chat/lib/workedRow";
import type {
  MessageOut,
  RunTimeline,
  WorkedGroupMember,
  WorkedGroupView,
} from "@/shared/lib/types";

type WorkedGroups = {
  /** By head message id: what its "Worked for …" row draws. */
  views: ReadonlyMap<string, WorkedGroupView>;
  /** Later members of a multi-message group, by id → whether it is the group's last. */
  foldedMembers: ReadonlyMap<string, { isTail: boolean }>;
  /** Task notices drawn inside a group's row instead of as rows of their own. */
  foldedNoticeIds: ReadonlySet<string>;
};

const sameView = (a: WorkedGroupView, b: WorkedGroupView): boolean =>
  a.latest === b.latest &&
  a.folded === b.folded &&
  a.segments.length === b.segments.length &&
  a.segments.every((segment, index) => {
    const other = b.segments[index];
    if (segment.message !== other.message || segment.kind !== other.kind) return false;
    if (segment.kind === "notice" || other.kind === "notice") return true;
    return (
      segment.timeline === other.timeline &&
      segment.isStreaming === other.isStreaming &&
      segment.isTail === other.isTail
    );
  });

/**
 * One "Worked for …" row per answer group (ChatBody): the head message draws
 * it with every member's steps — the live member from the run's incremental
 * fold, the others from their persisted logs (shared with their own rows via
 * settledTimeline) — and the notices between them.
 *
 * A group's view keeps its identity while nothing it draws changed, so the
 * memoized ChatMessage of a settled group skips the renders a streaming answer
 * elsewhere causes; only the live group's view changes per frame.
 */
export function useWorkedGroups({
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
}): WorkedGroups {
  const previousRef = useRef<ReadonlyMap<string, WorkedGroupView>>(new Map());
  const groups = useMemo(() => {
    const views = new Map<string, WorkedGroupView>();
    const foldedMembers = new Map<string, { isTail: boolean }>();
    const foldedNoticeIds = new Set<string>();
    for (const layout of workedGroupLayout(messages, places)) {
      const segments = layout.items.map((item): WorkedGroupView["segments"][number] => {
        if (item.kind === "notice") return item;
        const streaming = isStreaming && streamingMessageId === item.message.id;
        const member: WorkedGroupMember = {
          kind: "member",
          message: item.message,
          isTail: item.isTail,
          timeline: streaming && liveTimeline ? liveTimeline : settledTimeline(item.message),
          isStreaming: streaming,
        };
        return member;
      });
      const memberIds = layout.items.filter((item) => item.kind === "member").map((item) => item.message.id);
      // Several messages fold into one row only when something would be in it;
      // a group of plain replies keeps each reply (and notice) as it was.
      const folded =
        memberIds.length > 1 &&
        segments.some(
          (segment) => segment.kind === "member" && hasRowContent(segment.timeline.blocks, segment.isTail),
        );
      const view: WorkedGroupView = { headId: layout.headId, memberIds, segments, latest: layout.latest, folded };
      const previous = previousRef.current.get(layout.headId);
      views.set(layout.headId, previous && sameView(previous, view) ? previous : view);
      if (!folded) continue;
      for (const item of layout.items) {
        if (item.kind === "notice") foldedNoticeIds.add(item.message.id);
        else if (item.message.id !== layout.headId) foldedMembers.set(item.message.id, { isTail: item.isTail });
      }
    }
    return { views, foldedMembers, foldedNoticeIds };
  }, [messages, places, streamingMessageId, liveTimeline, isStreaming]);
  // Remembered after the render that made them, for the next one to reuse.
  previousRef.current = groups.views;
  return groups;
}
