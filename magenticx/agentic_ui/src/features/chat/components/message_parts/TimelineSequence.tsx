import { Fragment, useCallback, useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Clock } from "lucide-react";
import { isToldByAgentCards, subagentRunStatus, subagentTree } from "@/features/inference";
import type {
  AttachmentOut,
  MessageOut,
  ResearchBlock,
  RunTimeline,
  SubagentBlock,
  SubagentRunStatus,
  TimelineBlock,
} from "@/shared/lib/types";
import { ArtifactTileRow } from "./ArtifactCard";
import { BLOCK_REGISTRY, type BlockRenderContext } from "./block-registry";
import { useStableHandlers } from "@/shared/hooks/useStableHandlers";
import { withAgentTalk } from "@/features/chat/lib/agentTalk";
import { splitWholeBlocks, splitWorkedBlocks } from "@/features/chat/lib/workedRow";
import { artifactRuns } from "@/features/chat/lib/artifactRuns";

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
   * The chat answer's "Worked for …" row (AgentRunTimeline): given, the blocks
   * up to the run's last step render inside what it returns and only the
   * answer after them renders below it (`splitWorkedBlocks`). Each block is
   * still built here, against the whole sequence, so its live state and Done
   * sentinel do not depend on the split. Left out (the agent map, the side
   * panels), the blocks render as one flat sequence.
   */
  stepsFrame?: (steps: ReactNode[]) => ReactNode;
  /**
   * One message of an answer group whose row its head draws: render only the
   * blocks inside the row (the head draws them there) or only those outside
   * it (the message's own place). `whole`: a member before the group's last,
   * all of whose blocks go inside but its deliverables (`splitWholeBlocks`).
   */
  only?: "inside" | "outside";
  whole?: boolean;
  /**
   * Blocks drawn elsewhere, by id: a folded group's later member leaves the
   * deliverables its head draws together under the row (`foldedDeliverables`).
   */
  skip?: ReadonlySet<string>;
};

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
  stepsFrame,
  only,
  whole = false,
  skip,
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
    for (const raw of timeline.blocks) {
      let block = raw;
      if (research && block.kind === "thinking") {
        const items = block.items.filter((item) => item.kind !== "tool");
        if (!items.length) {
          dropped = true;
          continue;
        }
        if (items.length !== block.items.length) block = { ...block, items };
      }
      // "Approved · Start the sub-agent" says nothing the sub-agent's card does not.
      if (block.kind === "thinking" && block.items.some((item) => item.kind === "hitl" && isToldByAgentCards(item))) {
        const items = block.items.filter((item) => item.kind !== "hitl" || !isToldByAgentCards(item));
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
  }, [timeline, statusOf, tree]);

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

  const splits = Boolean(stepsFrame) || only !== undefined;
  // Ended (or its pause expired): no question of it can still be waiting.
  const settled = Boolean(timeline.terminalStatus) || timeline.pauseExpiredAfter !== undefined;
  const split = useMemo(
    () =>
      !splits
        ? null
        : whole
          ? splitWholeBlocks(renderBlocks, settled)
          : splitWorkedBlocks(renderBlocks, settled),
    [splits, whole, renderBlocks, settled],
  );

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
      doneStatus:
        timeline.terminal && isLast
          ? timeline.terminalStatus
          : !isLastBlock
            ? "completed"
            : undefined,
      runStatus: runLive ? "live" : timeline.terminal ? timeline.terminalStatus : undefined,
      fallbackDurationSeconds: isLast ? fallbackThinkingSeconds : null,
      open,
      onOpenChange: togglerFor(expandKey),
      message,
      onDownloadAttachment,
      onLoadAttachment,
      onPreviewAttachment,
      timeline,
    };
    return <Fragment key={block.id}>{BLOCK_REGISTRY[block.kind](block, ctx)}</Fragment>;
  });

  // Presented files that end up next to each other (in the order shown, so
  // deliverables lifted out of the "Worked for" row join the ones after it)
  // share one row of tiles that wraps, instead of stacking one per line.
  const place = (indexes: number[]): ReactNode[] =>
    artifactRuns(
      skip ? indexes.filter((index) => !skip.has(renderBlocks[index].id)) : indexes,
      (index) => renderBlocks[index],
    ).map((run) =>
      run.kind === "single" ? (
        nodes[run.item]
      ) : (
        <ArtifactTileRow key={`artifacts:${renderBlocks[run.items[0]].id}`}>
          {run.items.map((index) => nodes[index])}
        </ArtifactTileRow>
      ),
    );
  const all = () => place(renderBlocks.map((_, index) => index));
  // A question that waited past its command's limit (the bridge cancelled the run): a
  // plain line under the answer says so, since there may be no card to carry it.
  const expired =
    timeline.pauseExpiredAfter !== undefined ? (
      <PauseExpiredNote key="pause-expired" seconds={timeline.pauseExpiredAfter} />
    ) : null;

  if (only) {
    // No step at all: nothing goes inside, the whole answer stays outside.
    const part = split ? (only === "inside" ? split.steps : split.final) : null;
    if (!part) return only === "inside" ? null : <>{all()}{expired}</>;
    return <>{place(part)}{only === "inside" ? null : expired}</>;
  }
  if (!split || !stepsFrame) return <>{all()}{expired}</>;
  return (
    <>
      {stepsFrame(place(split.steps))}
      {place(split.final)}
      {expired}
    </>
  );
}

function PauseExpiredNote({ seconds }: { seconds: number }) {
  const { t } = useTranslation("chat");
  return (
    <p className="mt-2 flex items-center gap-2 text-[13px] text-muted-foreground" data-testid="pause-expired">
      <Clock className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {t("pauseExpired", { count: Math.max(1, Math.round(seconds / 60)) })}
    </p>
  );
}
