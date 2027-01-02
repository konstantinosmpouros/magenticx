import type { ReactNode } from "react";
import type {
  AgentMessageBlock,
  AgentTalkBlock,
  ArtifactBlock,
  ChartBlock,
  CompactionBlock,
  AttachmentOut,
  ContentBlock,
  MessageOut,
  SubagentBlock,
  SubagentRunStatus,
  TaskInputBlock,
  TaskRefBlock,
  TaskSettledBlock,
  ThinkingBlock,
  TimelineBlock,
  TimelineTerminalStatus,
  UserInterjectionBlock,
  WorkflowBuildBlock,
  ResearchBlock,
  LivePageBlock,
  RunTimeline,
  ScheduleBlock,
  StartedConversationBlock,
  ToolDraft,
} from "@/shared/lib/types";
import { ArtifactCard } from "./ArtifactCard";
import { CompactionMarker } from "./ConversationMarkers";
import { ContentBlockView } from "./Content";
import { CoTBlock } from "./CoTBlock";
import { SubagentTreeCard } from "./SubagentTreeCard";
import { AgentMessageRow, AgentTalkRow } from "./AgentTalk";
import { ScheduleCard } from "./ScheduleCard";
import { StartedConversationRow } from "./StartedConversationRow";
import { TaskRefBlockView } from "./TaskRefBlockView";
import { TaskSettledMarker } from "./TaskSettledMarker";
import { UserInterjectionBlockView } from "./UserInterjectionBlockView";
import { ChartDraftCard, LazyChartCard } from "./LazyChartCard";
import { WorkflowBuildCard } from "./WorkflowBuildCard";
import { ResearchCard } from "./ResearchCard";
import { LivePageCard } from "./LivePageCard";
import { draftedChart, draftedStart } from "@/features/chat/lib/liveSteps";

// Cross-block state the sequencer computes and threads to each object. The
// data model deliberately doesn't carry these — they depend on a block's
// position among its siblings — so they live here, not on the block.
export type BlockRenderContext = {
  runId: string;
  subagentIndex: number;
  isLiveActive: boolean;
  // The whole answer is live on this screen (not just this block): its text
  // is not stored yet, so its remote images are only displayed, not saved.
  isStreaming: boolean;
  // A sub-agent block's status as its card shows it (`subagentRunStatus`):
  // computed from the whole run (live or not, pending approvals), not the block.
  subagentStatus?: SubagentRunStatus | null;
  // Set where a sub-agent card opens the sub-agent elsewhere (the agent map)
  // instead of expanding in place.
  onOpenSubagent?: (block: SubagentBlock) => void;
  // The run's delegation tree: a sub-agent card draws its own sub-agents
  // inside it. Every card's status comes from the same function.
  subagentChildrenOf?: (block: SubagentBlock) => SubagentBlock[];
  subagentStatusOf?: (block: SubagentBlock) => SubagentRunStatus | null;
  // Opens a sub-agent a thinking block's agent delegated to (the agent map's
  // transcript), from its "Delegated to" row.
  onOpenDelegation?: (taskId: string) => void;
  /** The background task whose own timeline this is; absent in an answer of the main agent. */
  ownerTaskId?: string;
  /** How long a thinking block took, without its waits on the user (`workedMs`); null when unknown. */
  ms?: number | null;
  /** Set on the run's last work when it did not complete. */
  ended?: "cancelled" | "failed";
  /** The whole run: still going, or how it ended (a workflow card reads it). */
  runStatus?: "live" | TimelineTerminalStatus;
  /** What is being written beside a thinking block's own steps, in words (`draftsTitle`). */
  doingNow?: string | null;
  open: boolean;
  onOpenChange: () => void;
  // Threaded from ChatMessage so an inline artifact block can reconcile to the
  // owning message's generated attachment and reuse the download/preview
  // handlers. Absent in read-only render contexts.
  message?: MessageOut;
  onDownloadAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
  /** Fetches an attachment's bytes (a generated image shown inline). */
  onLoadAttachment?: (attachment: AttachmentOut, message: MessageOut) => Promise<Blob>;
  onPreviewAttachment?: (attachment: AttachmentOut, message: MessageOut) => void;
  /** The whole answer: the cards of a research and of a live page read their steps from it. */
  timeline?: RunTimeline;
};

/**
 * A call being written whose result is a card of its own, drawn as that card
 * filling in: a sub-agent being started (its name, its task typing in) or a
 * chart (its title over a skeleton). A function, like the registry's: the
 * element of a sub-agent is then the very one of its launch (`task_ref`), and
 * the card stays when that comes.
 */
export function drawDraft(draft: ToolDraft): ReactNode {
  if (draft.tool === "render_chart") return <ChartDraftCard {...draftedChart(draft)} />;
  const block: TaskRefBlock = { kind: "task_ref", id: draft.toolCallId, taskId: "", ...draftedStart(draft) };
  return <TaskRefBlockView block={block} drafting />;
}

// The construction object: maps each top-level block kind to its rendering
// object. Keyed on TimelineBlock["kind"], so adding a block kind is a compile
// error here until it's handled.
export const BLOCK_REGISTRY: Record<
  TimelineBlock["kind"],
  (block: TimelineBlock, ctx: BlockRenderContext) => ReactNode
> = {
  content: (block, ctx) => (
    <ContentBlockView
      block={block as ContentBlock}
      streaming={ctx.isLiveActive}
      message={ctx.message}
      answerStreaming={ctx.isStreaming}
    />
  ),
  chart: (block) => <LazyChartCard block={block as ChartBlock} />,
  // One card per workflow build (plan 50 R10): live, then its draft tile.
  workflow_build: (block, ctx) => (
    <WorkflowBuildCard block={block as WorkflowBuildBlock} run={ctx.runStatus} />
  ),
  // Deep research's one card per answer (plan 06): live, then its report tile.
  research: (block, ctx) => (
    <ResearchCard
      block={block as ResearchBlock}
      run={ctx.runStatus}
      message={ctx.message}
      onDownload={ctx.onDownloadAttachment}
      timeline={ctx.timeline ?? null}
    />
  ),
  // A live page's card, one per version: built, then the page itself in small.
  live_page: (block, ctx) => (
    <LivePageCard
      block={block as LivePageBlock}
      run={ctx.runStatus}
      timeline={ctx.timeline ?? null}
    />
  ),
  compaction: (block, ctx) => {
    const compaction = block as CompactionBlock;
    // A compaction still "running" when the run is no longer live never
    // finished — the agent's state was not changed, so there is nothing to mark.
    if (compaction.status === "running" && !ctx.isLiveActive) return null;
    return (
      <CompactionMarker
        trigger="auto"
        status={compaction.status}
        freed={compaction.freed}
        tokensBefore={compaction.tokensBefore}
        tokensAfter={compaction.tokensAfter}
        summarizedMessages={compaction.summarizedMessages}
        keptMessages={compaction.keptMessages}
      />
    );
  },
  artifact: (block, ctx) => (
    <ArtifactCard
      block={block as ArtifactBlock}
      message={ctx.message}
      onDownload={ctx.onDownloadAttachment}
      onLoad={ctx.onLoadAttachment}
      onPreview={ctx.onPreviewAttachment}
    />
  ),
  subagent: (block, ctx) => (
    <SubagentTreeCard
      block={block as SubagentBlock}
      index={ctx.subagentIndex}
      childrenOf={ctx.subagentChildrenOf ?? (() => [])}
      statusOf={ctx.subagentStatusOf ?? (() => ctx.subagentStatus ?? null)}
      onOpen={ctx.onOpenSubagent}
    />
  ),
  // Async tasks (plan 41): the launch point, live from the conversation's task
  // tree, and the inline marker of a result pulled into this run.
  task_ref: (block) => <TaskRefBlockView block={block as TaskRefBlock} />,
  task_settled: (block) => <TaskSettledMarker block={block as TaskSettledBlock} />,
  // The talk between agents (plan 56): what this one read, wrote and looked into.
  agent_message: (block, ctx) => <AgentMessageRow block={block as AgentMessageBlock} ownerTaskId={ctx.ownerTaskId} />,
  agent_talk: (block, ctx) => <AgentTalkRow tool={(block as AgentTalkBlock).tool} ownerTaskId={ctx.ownerTaskId} />,
  started_conversation: (block) => <StartedConversationRow tool={(block as StartedConversationBlock).tool} />,
  schedule: (block, ctx) => <ScheduleCard tool={(block as ScheduleBlock).tool} ended={ctx.runStatus !== "live"} />,
  // The message that made a finished task go on: from the agent that started it.
  task_input: (block, ctx) => (
    <AgentMessageRow
      block={{ sender: "parent", taskId: "", name: "", text: (block as TaskInputBlock).text }}
      ownerTaskId={ctx.ownerTaskId}
    />
  ),
  // Steering: a message the user sent while the run worked, where it was read.
  user_interjection: (block) => <UserInterjectionBlockView block={block as UserInterjectionBlock} />,
  thinking: (block, ctx) => (
    <CoTBlock
      block={block as ThinkingBlock}
      runId={ctx.runId}
      isLiveActive={ctx.isLiveActive}
      doingNow={ctx.doingNow}
      ms={ctx.ms ?? null}
      ended={ctx.ended}
      open={ctx.open}
      onOpenChange={ctx.onOpenChange}
      onOpenDelegation={ctx.onOpenDelegation}
    />
  ),
};
