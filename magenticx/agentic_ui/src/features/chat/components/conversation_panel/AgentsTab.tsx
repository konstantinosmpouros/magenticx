/**
 * The panel's Agents tab: every sub-agent of the branch on one line each, the
 * ones that wait for an approval first, then the ones at work and the ones that ended, and the one that was clicked as
 * a conversation. The agent map stays the place to see who called whom
 * ("Agent flow" opens it in the centre).
 */
import { useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, Check, CircleSlash, Clock, Loader2, Square, X } from "lucide-react";

import { useBackgroundTasksContext, type BackgroundTasksContextValue } from "@/features/inference";
import { taskDisplayStatus } from "@/features/inference/taskTree";
import { agentNodeAriaLabel, isAgentSettled, type AgentMapNode } from "@/features/chat/lib/agentMap";
import { formatStepDuration } from "@/features/chat/lib/conversationPlans";
import { agentElapsedMs, type PanelAgent } from "@/features/chat/lib/conversationPanel";
import { latestStepTitle } from "@/features/chat/lib/cotTitle";
import { useMcpToolOriginOf } from "@/features/chat/lib/mcpToolOriginContext";
import { canStopTask, taskLatestStep } from "@/features/chat/lib/taskTreeAdapter";
import { useTaskClock } from "@/features/chat/hooks/useTaskClock";
import { STATUS_META } from "@/features/chat/components/message_parts/subagentStatus";
import type { McpToolOriginOf } from "@/features/chat/lib/mcpToolDirectory";
import { AgentMapIcon } from "@/shared/ui/agent-map-icon";
import { AgentsIcon } from "@/shared/ui/agents-icon";
import { cn } from "@/shared/lib/utils";
import { AgentConversation } from "../agent_map/AgentConversation";
import { BarButton, EmptyTab, LiveDot, PanelBar, PanelGroup, PanelRow, ROW_ICON, SMALL_BUTTON } from "./PanelParts";

function AgentIcon({ status }: { status: AgentMapNode["status"] }) {
  if (status === "failed") return <X className={cn(ROW_ICON, "text-destructive")} aria-hidden />;
  if (status === "cancelled") return <CircleSlash className={ROW_ICON} aria-hidden />;
  if (status === "awaiting_approval") return <Clock className={cn(ROW_ICON, "text-warning")} aria-hidden />;
  if (status === null || isAgentSettled(status)) return <Check className={cn(ROW_ICON, "text-primary")} aria-hidden />;
  return <LiveDot />;
}

/**
 * What an agent at work does now: its latest step, else what it was asked. One
 * that waits for an approval keeps its task (the icon says it waits): agents
 * are often started under one name, and only the task tells them apart.
 */
function agentNow(node: AgentMapNode, tasks: BackgroundTasksContextValue | null, originOf: McpToolOriginOf | null): string {
  if (node.status === "awaiting_approval") return node.task;
  if (node.status && node.status !== "running") return STATUS_META[node.status].label;
  const live = taskLatestStep(tasks?.tree.nodes[node.taskId], originOf);
  if (live) return live.text;
  const last = node.block.blocks[node.block.blocks.length - 1];
  return (last?.kind === "thinking" ? latestStepTitle(last.items, originOf) : null) ?? node.task;
}

/** Stop, for an agent that can be stopped on its own (a background one that still works). */
function StopAgent({ node, tasks }: { node: AgentMapNode; tasks: BackgroundTasksContextValue | null }) {
  const { t } = useTranslation("chat");
  const status = tasks && node.block.asyncTask ? taskDisplayStatus(tasks.tree, node.taskId) : null;
  if (!tasks || (status !== "stopping" && !canStopTask(status))) return null;
  const stopping = status === "stopping";
  return (
    <button
      type="button"
      disabled={stopping}
      onClick={() => void tasks.stopTask(node.taskId)}
      aria-label={stopping ? t("parts.stoppingName", { name: node.title }) : t("parts.stopName", { name: node.title })}
      title={stopping ? t("parts.stopping") : t("parts.stop")}
      className={SMALL_BUTTON}
    >
      {stopping ? (
        <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden />
      ) : (
        <Square className="h-2.5 w-2.5 fill-current" aria-hidden />
      )}
    </button>
  );
}

export function AgentsTab({
  waiting,
  running,
  finished,
  onOpenAgent,
  onOpenFlow,
}: {
  waiting: PanelAgent[];
  running: PanelAgent[];
  finished: PanelAgent[];
  onOpenAgent: (id: string) => void;
  onOpenFlow: () => void;
}) {
  const { t } = useTranslation("chat");
  const tasks = useBackgroundTasksContext();
  const originOf = useMcpToolOriginOf();
  const working = waiting.length + running.length;
  const now = useTaskClock(working > 0);
  const total = working + finished.length;
  if (!total) {
    return <EmptyTab icon={AgentsIcon} title={t("panel.empty.agents.title")} text={t("panel.empty.agents.text")} />;
  }
  const row = ({ node }: PanelAgent, live: boolean) => (
    <PanelRow
      key={node.id}
      icon={<AgentIcon status={node.status} />}
      name={node.title}
      note={live ? agentNow(node, tasks, originOf) : node.status === "done" || !node.status ? node.task : STATUS_META[node.status].label}
      end={formatStepDuration(agentElapsedMs(node, now))}
      strong={live}
      waiting={node.status === "awaiting_approval"}
      label={agentNodeAriaLabel(node)}
      onOpen={() => onOpenAgent(node.id)}
      action={live ? <StopAgent node={node} tasks={tasks} /> : null}
    />
  );
  return (
    <>
      <PanelBar
        end={
          <BarButton icon={AgentMapIcon} onClick={onOpenFlow}>
            {t("panel.agentFlow")}
          </BarButton>
        }
      >
        {t("panel.agents", { count: total })}
      </PanelBar>
      <PanelGroup title={t("panel.waiting")} count={waiting.length} waiting>
        {waiting.map((agent) => row(agent, true))}
      </PanelGroup>
      <PanelGroup title={t("panel.running")} count={running.length} live>
        {running.map((agent) => row(agent, true))}
      </PanelGroup>
      {/* Keyed on it, so it opens by itself when the last one at work ends: closed, the tab would look empty. */}
      <PanelGroup
        key={working ? "beside" : "alone"}
        title={t("panel.finished")}
        count={finished.length}
        defaultOpen={!working}
      >
        {finished.map((agent) => row(agent, false))}
      </PanelGroup>
    </>
  );
}

/** How near the end (px) still counts as reading the newest line. */
const NEAR_END_PX = 48;

/** Opens at the newest line of an agent at work and stays there until the reader scrolls up. */
function useFollowEnd(scrollerRef: RefObject<HTMLElement>, contentRef: RefObject<HTMLElement>, live: boolean) {
  useEffect(() => {
    const scroller = scrollerRef.current;
    const content = contentRef.current;
    if (!live || !scroller || !content || typeof ResizeObserver === "undefined") return;
    let following = true;
    const onScroll = () => {
      following = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < NEAR_END_PX;
    };
    const observer = new ResizeObserver(() => {
      if (following) scroller.scrollTop = scroller.scrollHeight;
    });
    scroller.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(content);
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [scrollerRef, contentRef, live]);
}

/** One agent, opened: what it was asked and its work, with the way back to the list. */
export function AgentTab({
  agent,
  agentName,
  scrollerRef,
  onBack,
  onOpenAgent,
}: {
  agent: PanelAgent;
  /** The conversation's main agent: who asked a top-level one. */
  agentName: string;
  scrollerRef: RefObject<HTMLElement>;
  onBack: () => void;
  onOpenAgent: (id: string) => void;
}) {
  const { t } = useTranslation("chat");
  const { node, answer, parent } = agent;
  const tasks = useBackgroundTasksContext();
  const live = node.status !== null && !isAgentSettled(node.status);
  const now = useTaskClock(live);
  const contentRef = useRef<HTMLDivElement>(null);
  useFollowEnd(scrollerRef, contentRef, live);
  return (
    <>
      {/* The shadow paints the strip above it too: while the text scrolls, the browser can draw the
          bar a few pixels late, and lines of text show there. */}
      <div className="sticky -top-2 z-10 -mx-2 -mt-2 bg-card px-2 pt-2 shadow-[0_-8px_0_hsl(var(--card))]">
        <PanelBar
          end={
            <>
              {node.status && node.status !== "done" ? <span>{STATUS_META[node.status].label}</span> : null}
              <span className="tabular-nums">{formatStepDuration(agentElapsedMs(node, now))}</span>
              <StopAgent node={node} tasks={tasks} />
            </>
          }
        >
          <button
            type="button"
            onClick={onBack}
            className="-ml-1 inline-flex h-7 items-center gap-1.5 rounded-md px-1 transition-colors hover:text-foreground focus-ring"
          >
            <ArrowLeft className="h-3.5 w-3.5" aria-hidden />
            {t("panel.tab.agents")}
          </button>
        </PanelBar>
      </div>
      <div ref={contentRef} className="flex flex-1 flex-col px-2 pb-2 pt-2">
        <AgentConversation
          key={node.id}
          node={node}
          answer={answer}
          from={parent?.title ?? agentName}
          onOpenNode={onOpenAgent}
        />
      </div>
    </>
  );
}
