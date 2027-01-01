import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
import { isToldElsewhere, subagentRunStatus, subagentTree } from "@/features/inference";
import type {
  AttachmentOut,
  MessageOut,
  ResearchBlock,
  RunTimeline,
  SubagentBlock,
  SubagentRunStatus,
  ThinkingBlock,
  TimelineBlock,
} from "@/shared/lib/types";
import { ArtifactTileRow } from "./ArtifactCard";
import { BLOCK_REGISTRY, drawDraft, type BlockRenderContext } from "./block-registry";
import { CoTBlock } from "./CoTBlock";
import { useStableHandlers } from "@/shared/hooks/useStableHandlers";
import { withAgentTalk } from "@/features/chat/lib/agentTalk";
import { stretchMs, workedMs, workStretches } from "@/features/chat/lib/workedRow";
import { artifactRuns } from "@/features/chat/lib/artifactRuns";
import { itemsToldByPages } from "@/features/chat/lib/livePageSteps";
import { draftsTitle } from "@/features/chat/lib/liveSteps";

/**
 * How sub-agent cards behave when the timeline is not an answer of its own —
 * the agent map shows one sub-agent's reply this way: the cards take their
 * status from the map, and a click opens the sub-agent there instead of
 * expanding the card.
 */
export type TimelineSubagentLinks = {
  statusOf: (block: SubagentBlock) => SubagentRunStatus | null;
  onOpen: (block: SubagentBlock) => void;
};

type TimelineSequenceProps = {
  timeline: RunTimeline;
  runId: string;
  isStreaming: boolean;
  fallbackThinkingSeconds?: number | null;
  expandedThinking: Record<string, boolean>;
  onToggleThinking: (key: string, next?: boolean) => void;
  // Threaded to inline artifact blocks so they can reconcile to the message's
  // generated attachment and reuse the download/preview handlers.
  message?: MessageOut;
  onDownloadAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
  /** Fetches an attachment's bytes (a generated image shown inline). */
  onLoadAttachment?: (attachment: AttachmentOut, message: MessageOut) => Promise<Blob>;
  onPreviewAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
  subagentLinks?: TimelineSubagentLinks;
  /** The background task whose own timeline this is (its drill-down): "the parent" is who started it. */
  ownerTaskId?: string;
  /**
   * The answer is done: each stretch of thoughts and tools between two things
   * that stay in view is one row (`workStretches`). Left out while it works,
   * and in the agent map and the side panels: every thinking block is then a
   * row of its own.
   */
  fold?: boolean;
};

const draftKey = (toolCallId: string): string => `draft:${toolCallId}`;

/** A card that was being written keeps the place of its draft, so it becomes the card instead of being swapped for it. */
const keyOf = (block: TimelineBlock): string => ("draftId" in block && block.draftId ? draftKey(block.draftId) : block.id);

// The timeline construction object: walks the folded block sequence, computes
// the per-block state the data model doesn't carry (it depends on sibling
// positions), and maps each block to its rendering object via BLOCK_REGISTRY.
export function TimelineSequence({
  timeline,
  runId,
  isStreaming,
  fallbackThinkingSeconds,
  expandedThinking,
  onToggleThinking,
  message,
  onDownloadAttachment,
  onLoadAttachment,
  onPreviewAttachment,
  subagentLinks,
  ownerTaskId,
  fold = false,
}: TimelineSequenceProps) {
  // Sub-agent cards stay inline for good — while the run streams and after it
  // settles (also on reload), each with its final status. Only a `task` call
  // that never ran (rejected at its approval, or the run ended first) has no
  // card: dropping it would leave the thinking blocks around it stacked
  // back-to-back, so those neighbours merge into one "Thought for Ns".
  const runLive = isStreaming && !timeline.terminal;
  const statusOf = useCallback(
    (block: SubagentBlock) =>
      subagentLinks ? subagentLinks.statusOf(block) : subagentRunStatus(block, timeline, runLive),
    [subagentLinks, timeline, runLive],
  );
  // A sub-agent that another sub-agent delegated to is drawn inside that
  // one's card, not as a card of its own beside it.
  const tree = useMemo(() => subagentTree(timeline), [timeline]);
  const openDelegation = useMemo(() => {
    if (!subagentLinks) return undefined;
    return (taskId: string) => {
      const target = timeline.blocks.find(
        (block): block is SubagentBlock => block.kind === "subagent" && block.taskId === taskId,
      );
      if (target) subagentLinks.onOpen(target);
    };
  }, [subagentLinks, timeline]);
  const renderBlocks = useMemo<TimelineBlock[]>(() => {
    const merged: TimelineBlock[] = [];
    let dropped = false;
    // A Deep research answer (plan 06): its card stands in for the run's tool
    // steps (searches, reads, writes — they feed the card's Activity tab), and
    // for a presented copy of its own report, which the tile opens.
    const research = timeline.blocks.find((block): block is ResearchBlock => block.kind === "research");
    // A live page's card tells the reads and writes the page was made with.
    const toldByPages = itemsToldByPages(timeline, runLive);
    for (const raw of timeline.blocks) {
      let block = raw;
      if ((research || toldByPages.size) && block.kind === "thinking") {
        const items = block.items.filter((item) => item.kind !== "tool" || !(research || toldByPages.has(item.id)));
        if (!items.length) {
          dropped = true;
          continue;
        }
        if (items.length !== block.items.length) block = { ...block, items };
      }
      // "Approved · Start the sub-agent" says nothing the sub-agent's card does not.
      if (block.kind === "thinking" && block.items.some((item) => item.kind === "hitl" && isToldElsewhere(item))) {
        const items = block.items.filter((item) => item.kind !== "hitl" || !isToldElsewhere(item));
        if (!items.length) {
          dropped = true;
          continue;
        }
        block = { ...block, items };
      }
      if (research && block.kind === "artifact" && block.path === research.documentPath) continue;
      if (block.kind === "subagent" && tree.isNested(block)) {
        dropped = true;
        continue;
      }
      if (block.kind === "subagent" && statusOf(block) === null) {
        dropped = true;
        continue;
      }
      const last = merged[merged.length - 1];
      if (dropped && block.kind === "thinking" && last?.kind === "thinking") {
        merged[merged.length - 1] = {
          ...last,
          items: [...last.items, ...block.items],
          startedAt: last.startedAt ?? block.startedAt,
          endedAt: block.endedAt ?? last.endedAt,
        };
        continue;
      }
      dropped = false;
      merged.push(block);
    }
    return withAgentTalk(merged);
  }, [timeline, statusOf, tree, runLive]);

  // Stable per-block callbacks (plan 45): an inline `() => onToggleThinking(…)`
  // and a delegation opener rebuilt with every timeline gave each CoTBlock new
  // props on every streamed frame, so its memo never held and every thought of
  // the answer re-rendered per token. Each toggler reads the block's current
  // open state and the latest handler when clicked.
  const openByKeyRef = useRef<Record<string, boolean>>({});
  const toggleRef = useRef(onToggleThinking);
  useLayoutEffect(() => {
    toggleRef.current = onToggleThinking;
  });
  const togglersRef = useRef(new Map<string, () => void>());
  const togglerFor = (expandKey: string) => {
    let toggler = togglersRef.current.get(expandKey);
    if (!toggler) {
      toggler = () => toggleRef.current(expandKey, !openByKeyRef.current[expandKey]);
      togglersRef.current.set(expandKey, toggler);
    }
    return toggler;
  };
  const { onOpenDelegation } = useStableHandlers({ onOpenDelegation: openDelegation });

  const lastThinkingIndex = useMemo(() => {
    for (let i = renderBlocks.length - 1; i >= 0; i -= 1) {
      if (renderBlocks[i].kind === "thinking") return i;
    }
    return -1;
  }, [renderBlocks]);

  // Ended (or its pause expired): no question of it can still be waiting.
  const settled = Boolean(timeline.terminalStatus) || timeline.pauseExpiredAfter !== undefined;
  const parts = useMemo(
    () => (fold ? workStretches(renderBlocks, settled) : renderBlocks.map((_, index) => ({ shown: index }))),
    [fold, renderBlocks, settled],
  );
  const ended =
    timeline.terminalStatus === "cancelled" || timeline.terminalStatus === "failed"
      ? timeline.terminalStatus
      : undefined;
  // Where a run that did not complete says so: on its last work.
  const lastWork = fold ? (parts.flatMap((part) => ("work" in part ? [part.work] : [])).at(-1) ?? []) : [lastThinkingIndex];
  /** A thinking block's own time; the run's stored thinking time stands in for a last one that left none. */
  const blockMs = (block: ThinkingBlock, isLast: boolean): number | null =>
    workedMs(block, timeline.timing) ??
    (isLast && typeof fallbackThinkingSeconds === "number" ? fallbackThinkingSeconds * 1000 : null);
  const drafts = (runLive && timeline.drafts) || [];
  const doingNow = draftsTitle(drafts);
  let subagentIndex = -1;
  const nodes = renderBlocks.map((block, index) => {
    if (block.kind === "subagent") subagentIndex += 1;
    const isLast = index === lastThinkingIndex;
    const isLastBlock = index === renderBlocks.length - 1;
    const isLiveActive = isStreaming && !timeline.terminal && isLastBlock;
    const expandKey = `${runId}:${block.id}`;
    // Collapsed until the user opens it, live or not: a running block shows
    // its newest step as a peek under its header (CoTBlock) instead.
    const open = expandedThinking[expandKey] ?? false;
    openByKeyRef.current[expandKey] = open;
    const ctx: BlockRenderContext = {
      runId,
      subagentIndex,
      isLiveActive,
      isStreaming,
      subagentStatus: block.kind === "subagent" ? statusOf(block) : undefined,
      onOpenSubagent: subagentLinks?.onOpen,
      subagentChildrenOf: tree.childrenOf,
      subagentStatusOf: statusOf,
      onOpenDelegation,
      ownerTaskId,
      ms: block.kind === "thinking" ? blockMs(block, isLast) : undefined,
      ended: lastWork.includes(index) ? ended : undefined,
      runStatus: runLive ? "live" : timeline.terminal ? timeline.terminalStatus : undefined,
      doingNow: isLiveActive ? doingNow : null,
      open,
      onOpenChange: togglerFor(expandKey),
      message,
      onDownloadAttachment,
      onLoadAttachment,
      onPreviewAttachment,
      timeline,
    };
    return <Fragment key={keyOf(block)}>{BLOCK_REGISTRY[block.kind](block, ctx)}</Fragment>;
  });

  /** One stretch of work as one row: its thinking blocks' steps in one chain of thought. */
  const stretch = (indexes: readonly number[]): ReactNode => {
    if (indexes.length === 1) return nodes[indexes[0]];
    const blocks = indexes.map((index) => renderBlocks[index]).filter((block): block is ThinkingBlock => block.kind === "thinking");
    const expandKey = `${runId}:${blocks[0].id}`;
    const open = expandedThinking[expandKey] ?? false;
    openByKeyRef.current[expandKey] = open;
    return (
      <CoTBlock
        key={blocks[0].id}
        block={{ kind: "thinking", id: blocks[0].id, items: blocks.flatMap((block) => block.items) }}
        runId={runId}
        isLiveActive={false}
        ms={stretchMs(blocks.map((block, at) => blockMs(block, indexes[at] === lastThinkingIndex)))}
        ended={lastWork.includes(indexes[0]) ? ended : undefined}
        open={open}
        onOpenChange={togglerFor(expandKey)}
        onOpenDelegation={onOpenDelegation}
      />
    );
  };

  // Presented files that stand next to each other share one row of tiles that
  // wraps, instead of stacking one per line.
  const drawn: ReactNode[] = artifactRuns(parts, (part) => renderBlocks["work" in part ? part.work[0] : part.shown]).map((run) =>
    run.kind === "single" ? (
      "work" in run.item ? stretch(run.item.work) : nodes[run.item.shown]
    ) : (
      <ArtifactTileRow key={`artifacts:${run.items.map((part) => ("work" in part ? "" : renderBlocks[part.shown].id))[0]}`}>
        {run.items.map((part) => ("work" in part ? null : nodes[part.shown]))}
      </ArtifactTileRow>
    ),
  );
  // After everything, where their cards will come. In the same list as the blocks: that keeps the place.
  for (const draft of drafts) {
    drawn.push(
      <Fragment key={draftKey(draft.toolCallId)}>
        {drawDraft(draft)}
      </Fragment>,
    );
  }
  return (
    <>
      {drawn}
      {/* A question that waited past its command's limit (the bridge cancelled the run):
          a plain line under the answer says so, since there may be no card to carry it. */}
      {timeline.pauseExpiredAfter !== undefined ? <PauseExpiredNote seconds={timeline.pauseExpiredAfter} /> : null}
    </>
  );
}

function PauseExpiredNote({ seconds }: { seconds: number }) {
  const { t } = useTranslation("chat");
  return (
    <p className="flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="pause-expired">
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {t("pauseExpired", { count: Math.max(1, Math.round(seconds / 60)) })}
    </p>
  );
}
