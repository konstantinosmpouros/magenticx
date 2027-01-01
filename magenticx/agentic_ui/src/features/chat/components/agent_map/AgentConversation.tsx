import { useTranslation } from "react-i18next";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { CornerDownRight } from "lucide-react";

import { cn, normalizeBulletMarkdown } from "@/shared/lib/utils";
import { Card } from "@/shared/ui/card";
import { Response } from "@/shared/ui/ai-elements/response";
import type { SubagentBlock } from "@/shared/lib/types";
import {
  BackgroundTasksContext,
  taskChildrenIndex,
  useBackgroundTasksContext,
  type BackgroundTasksContextValue,
  timelineHasParts,
} from "@/features/inference";
import {
  agentTranscript,
  flattenAgentNodes,
  type AgentMapAnswer,
  type AgentMapNode,
} from "@/features/chat/lib/agentMap";
import {
  TimelineSequence,
  type TimelineSubagentLinks,
} from "@/features/chat/components/message_parts/TimelineSequence";
import { AiTransitionIndicator } from "@/features/chat/components/AiTransitionIndicator";
import { TaskApprovals } from "@/features/chat/components/message_parts/TaskApprovals";
import { TaskTreeCards } from "@/features/chat/components/message_parts/TaskTreeCards";

const CLAMP_PX = 168;

/**
 * The instruction, as the chat draws a user message. A long one starts clipped
 * behind "Show more", as the approval card does.
 */
function InstructionBubble({ from, to, text }: { from: string; to: string; text: string }) {
  const { t } = useTranslation("chat");
  const bodyRef = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [open, setOpen] = useState(false);
  const markdown = useMemo(() => normalizeBulletMarkdown(text), [text]);

  useLayoutEffect(() => {
    const el = bodyRef.current;
    if (!el) return;
    const measure = () => setLong(el.scrollHeight > CLAMP_PX + 24);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [markdown]);

  return (
    <div className="flex flex-col items-end gap-1.5">
      <p className="flex max-w-full items-center gap-1.5 pr-1 text-[11px] text-muted-foreground">
        <CornerDownRight className="h-3 w-3 flex-shrink-0" aria-hidden />
        <span className="truncate">
          {from} <span aria-hidden>→</span>
          <span className="sr-only">{t("agentMap.to")}</span> {to}
        </span>
      </p>
      <Card className="agent-map-instruction ml-auto max-w-[88%] border-border bg-chat-user p-4 text-chat-user-foreground shadow-card">
        <div
          className={cn("relative min-w-0", long && !open && "overflow-hidden")}
          style={long && !open ? { maxHeight: CLAMP_PX } : undefined}
        >
          <div ref={bodyRef}>
            {markdown.trim() ? (
              <Response>{markdown}</Response>
            ) : (
              <p className="text-sm opacity-70">{t("agentMap.noInstruction")}</p>
            )}
          </div>
          {long && !open ? (
            <div
              aria-hidden
              className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-[hsl(var(--chat-user))] to-transparent"
            />
          ) : null}
        </div>
        {long ? (
          <button
            type="button"
            onClick={() => setOpen((value) => !value)}
            aria-expanded={open}
            className="mt-1.5 rounded text-xs font-medium underline-offset-2 opacity-80 hover:underline hover:opacity-100 focus-ring"
          >
            {open ? t("agentMap.showLess") : t("agentMap.showMore")}
          </button>
        ) : null}
      </Card>
    </div>
  );
}

type AgentConversationProps = {
  node: AgentMapNode;
  answer: AgentMapAnswer;
  /** Who gave the instruction: the sub-agent above it, else the main agent. */
  from: string;
  /** Opens one of the sub-agents it delegated to, in the same place. */
  onOpenNode: (id: string) => void;
};

/**
 * One sub-agent's work read as a conversation: the instruction it was given,
 * as a user message from the agent that delegated, and its reply drawn by the
 * main chat's own renderers. Read only. Shown by the agent map's detail and by
 * the conversation panel's Agents tab.
 */
export function AgentConversation({ node, answer, from, onOpenNode }: AgentConversationProps) {
  const { t } = useTranslation("chat");
  // A background task (plan 41) is read from its node's own
  // events (streamed while it is open here), its approvals answerable here.
  const tasks = useBackgroundTasksContext();
  const task = node.block.asyncTask ? tasks?.tree.tasks[node.taskId] : undefined;
  const taskTimeline = task ? tasks?.tree.nodes[node.taskId]?.timeline : undefined;
  const viewTask = tasks?.viewTask;
  const isTask = Boolean(node.block.asyncTask);
  useEffect(() => {
    if (!viewTask || !isTask) return;
    viewTask(node.taskId);
    return () => viewTask(null);
  }, [isTask, node.taskId, viewTask]);
  const transcript = useMemo(() => agentTranscript(node, taskTimeline), [node, taskTimeline]);
  const [expandedThinking, setExpandedThinking] = useState<Record<string, boolean>>({});
  const onToggleThinking = useCallback((key: string, next?: boolean) => {
    setExpandedThinking((current) => ({ ...current, [key]: next ?? !current[key] }));
  }, []);
  // Its sub-agents' cards: the map's status for each, and a click opens it here.
  // Stable while the children are (the panel re-renders every second while a
  // sub-agent runs), so the reply's blocks are not re-derived on each tick.
  const openNodeRef = useRef(onOpenNode);
  openNodeRef.current = onOpenNode;
  // A task card inside the reply opens that task here, a step deeper; one the
  // map does not hold is asked of the conversation's side panel.
  const mapTasks = useMemo<BackgroundTasksContextValue | null>(() => {
    if (!tasks) return null;
    const ids = new Set(flattenAgentNodes(answer.nodes).map((entry) => entry.id));
    return {
      ...tasks,
      openTask: (taskId: string | null) => {
        const id = taskId ? `${node.messageId}/${taskId}` : null;
        if (id && ids.has(id)) openNodeRef.current(id);
        else tasks.openTask(taskId);
      },
    };
  }, [answer.nodes, node.messageId, tasks]);
  // Its own tasks the reply does not already show at their launch point.
  const unreferencedChildren = useMemo(() => {
    if (!task || !tasks || !taskTimeline?.blocks.length) return [];
    const referenced = new Set(
      taskTimeline.blocks.flatMap((block) => (block.kind === "task_ref" ? [block.taskId] : [])),
    );
    return (taskChildrenIndex(tasks.tree).get(task.taskId) ?? []).filter(
      (child) => !referenced.has(child.taskId),
    );
  }, [task, taskTimeline, tasks]);
  const subagentLinks = useMemo<TimelineSubagentLinks>(() => {
    const byTask = new Map(node.children.map((child) => [child.taskId, child]));
    return {
      statusOf: (block: SubagentBlock) => byTask.get(block.taskId)?.status ?? null,
      onOpen: (block: SubagentBlock) => {
        const child = byTask.get(block.taskId);
        if (child) openNodeRef.current(child.id);
      },
    };
  }, [node.children]);

  const hasReply = timelineHasParts(transcript.timeline);

  return (
    <div className="flex flex-1 flex-col gap-5">
      <InstructionBubble
        from={from}
        to={node.title}
        text={transcript.instruction}
      />

      <BackgroundTasksContext.Provider value={mapTasks}>
        <div className="answer-parts w-full min-w-0 text-card-foreground">
          {hasReply ? (
            <TimelineSequence
              timeline={transcript.timeline}
              runId={node.messageId}
              ownerTaskId={task?.taskId}
              isStreaming={transcript.live}
              expandedThinking={expandedThinking}
              onToggleThinking={onToggleThinking}
              subagentLinks={subagentLinks}
            />
          ) : transcript.live ? null : (
            <p className="text-sm text-muted-foreground">{t("agentMap.noReply")}</p>
          )}
          {/* Why it failed; with no text of its own the reply already is this. */}
          {task?.status === "error" && task.error && taskTimeline?.blocks.length ? (
            <p className="rounded-2xl border border-destructive/25 bg-destructive/[0.06] px-3 py-2 text-sm text-destructive [overflow-wrap:anywhere]">
              {task.error}
            </p>
          ) : null}
          {/* Before its first step, the thinking orb the chat shows. */}
          <AiTransitionIndicator visible={transcript.live && !hasReply} />
          {unreferencedChildren.length && mapTasks ? (
            <section aria-label={t("agentMap.subagents")} className="space-y-1.5">
              <p className="px-1 text-xs text-muted-foreground">{t("agentMap.subagents")}</p>
              <TaskTreeCards
                roots={unreferencedChildren}
                tasks={mapTasks}
                defaultCollapsedSections
              />
            </section>
          ) : null}
        </div>
      </BackgroundTasksContext.Provider>

      {/* Where the chat has its own: at the foot, in view however long the work
          above it is. A tall one scrolls inside, or its top could not be reached. */}
      {task?.status === "waiting" && mapTasks ? (
        <div className="scrollbar-muted sticky bottom-0 z-10 mt-auto max-h-[70dvh] shrink-0 space-y-3 overflow-y-auto rounded-[1.4rem] bg-card">
          <TaskApprovals task={task} tasks={mapTasks} />
        </div>
      ) : null}
    </div>
  );
}
