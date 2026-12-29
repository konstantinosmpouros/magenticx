import { useTranslation } from "react-i18next";
import type { ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { Bot, CornerDownRight, MessageSquare, Timer, Wrench } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { agentNodeDuration, type AgentMapAnswer, type AgentMapNode } from "@/features/chat/lib/agentMap";
import { STATUS_META } from "@/features/chat/components/message_parts/subagentStatus";
import { AgentConversation } from "./AgentConversation";

// The agent map's detail view: one sub-agent, opened from the tree. A header
// with what it is and where it sits (the answer, the sub-agent that delegated
// to it), then its work read as a conversation: the instruction it was given,
// as a user message from the agent that delegated, and its reply drawn by the
// main chat's own renderers (thinking and tool steps, Markdown with diagrams
// and tables, the cards of the sub-agents it delegated to — a click on one
// opens it here, a step deeper). Read only: there is no composer.

const EASE = [0.22, 1, 0.36, 1] as const;

type AgentMapDetailProps = {
  node: AgentMapNode;
  answer: AgentMapAnswer;
  /** The sub-agents above it, outermost first. */
  ancestors: AgentMapNode[];
  /** The conversation's main agent: who delegated to a top-level sub-agent. */
  agentName: string;
  onOpenNode: (id: string) => void;
  now: number;
};

function Fact({ icon: Icon, children }: { icon: typeof Bot; children: ReactNode }) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 rounded-full border border-border/60 bg-background/70 px-2.5 py-1 text-xs text-muted-foreground tabular-nums">
      <Icon className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground/80" aria-hidden />
      <span className="min-w-0 truncate">{children}</span>
    </span>
  );
}

export function AgentMapDetail({
  node,
  answer,
  ancestors,
  agentName,
  onOpenNode,
  now,
}: AgentMapDetailProps) {
  const { t } = useTranslation("chat");
  const reduceMotion = useReducedMotion();
  const meta = node.status ? STATUS_META[node.status] : null;
  const active = node.status === "running";
  const duration = agentNodeDuration(node, now);
  const parent = ancestors[ancestors.length - 1];
  const reveal = (step: number) =>
    reduceMotion
      ? { initial: { opacity: 0 }, animate: { opacity: 1 } }
      : {
          initial: { opacity: 0, y: 8 },
          animate: { opacity: 1, y: 0 },
          transition: { duration: 0.32, ease: EASE, delay: 0.05 + step * 0.05 },
        };

  return (
    <div className="space-y-5 pb-2">
      <motion.header {...reveal(0)} className="flex items-start gap-3.5">
        <span
          className={cn(
            "relative flex h-12 w-12 flex-shrink-0 items-center justify-center rounded-2xl border",
            active
              ? "border-[hsl(var(--subagent-active)/0.35)] bg-[hsl(var(--subagent-active)/0.12)] text-[hsl(var(--subagent-active))] shadow-[0_0_24px_-4px_hsl(var(--subagent-active-glow)/0.7)]"
              : "border-border/70 bg-primary/[0.08] text-primary",
          )}
        >
          <Bot className="h-5 w-5" aria-hidden />
        </span>
        <div className="flex min-h-12 min-w-0 flex-1 flex-col justify-center gap-0.5">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <h3 className="min-w-0 truncate text-lg font-semibold tracking-tight text-foreground">
              {node.title}
            </h3>
            {meta ? (
              <span
                className={cn(
                  "flex flex-shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium",
                  meta.chip,
                )}
              >
                {meta.icon}
                {meta.label}
              </span>
            ) : null}
          </div>
          {node.type ? (
            <p className="truncate font-mono text-xs text-muted-foreground">{node.type}</p>
          ) : null}
        </div>
      </motion.header>

      <motion.div {...reveal(1)} className="flex flex-wrap gap-2">
        <Fact icon={MessageSquare}>
          {t("agentMap.questionFact", { number: answer.number, question: answer.question || t("agentMap.untitledQuestion") })}
        </Fact>
        {parent ? <Fact icon={CornerDownRight}>{t("agentMap.delegatedBy", { name: parent.title })}</Fact> : null}
        {duration ? <Fact icon={Timer}>{duration}</Fact> : null}
        {node.toolCount ? (
          <Fact icon={Wrench}>
            {t("agentMap.toolCalls", { count: node.toolCount })}
          </Fact>
        ) : null}
      </motion.div>

      {/* The conversation. Keyed by node: another sub-agent mounts fresh, its
          thinking blocks in their own default state. */}
      <motion.section
        key={node.id}
        {...reveal(2)}
        aria-label={t("agentMap.conversationAria", { name: node.title })}
        className="space-y-5 border-t border-border/50 pt-5"
      >
        <AgentConversation
          node={node}
          answer={answer}
          from={parent?.title ?? agentName}
          onOpenNode={onOpenNode}
        />
      </motion.section>
    </div>
  );
}
