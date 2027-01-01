import { useTranslation } from "react-i18next";
import { TimelineSequence } from "@/features/chat/components/message_parts/TimelineSequence";
import { ShimmeringText } from "@/shared/ui/shadcn-io/shimmering-text";
import { cn } from "@/shared/lib/utils";
import { timelineHasParts } from "@/features/inference";
import type { AttachmentOut, MessageOut, RunTimeline } from "@/shared/lib/types";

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
};

// AgentRunTimeline renders the whole body of an assistant message as the
// temporal block sequence the reducer derived from the run's event log: what
// the agent wrote, made and was told, always in view, and between them its
// work: thoughts, tool executions and inline approvals.
//
// Each stretch of thoughts and tools is one row that opens to its steps:
// "Worked for 9s · 3 MCP tools, 1 web search", or "Thought for 4s" when it only
// thought. The sub-agents' cards always stay in view. Every message of an answer group (an orchestrator's reply
// plus one wake-up per finished background task) draws its own part, in its
// place. Which rows are open is `expandedThinking`, by run and first block.
// The gap between the parts is one, whatever they are (styles/answer.css).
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
}: AgentRunTimelineProps) {
  const { t } = useTranslation("chat");

  if (!timelineHasParts(timeline)) {
    if (!isStreaming) return null;
    return (
      <div className={cn("flex w-full", className)}>
        <ShimmeringText
          text={t("misc.reasoning")}
          duration={1.1}
          pause={1.4}
          color="hsl(var(--muted-foreground))"
          shimmeringColor="#2b2d36"
          className="text-sm font-medium"
        />
      </div>
    );
  }

  return (
    <div className={cn("answer-parts w-full", className)}>
      <TimelineSequence
        timeline={timeline}
        runId={runId}
        isStreaming={isStreaming}
        fallbackThinkingSeconds={fallbackThinkingSeconds}
        expandedThinking={expandedThinking}
        onToggleThinking={onToggleThinking}
        message={message}
        onDownloadAttachment={onDownloadAttachment}
        onLoadAttachment={onLoadAttachment}
        onPreviewAttachment={onPreviewAttachment}
        fold={!isStreaming || timeline.terminal}
      />
    </div>
  );
}
