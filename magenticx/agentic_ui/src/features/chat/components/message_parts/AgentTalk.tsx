import type { ReactNode } from "react";
import { Trans, useTranslation } from "react-i18next";
import { ArrowDownLeft, ArrowUpRight, ChevronDown, ScanSearch, Wrench, type LucideIcon } from "lucide-react";

import { toTitleCase, useBackgroundTasksContext } from "@/features/inference";
import { CHECK_SESSION_TOOL, MESSAGE_AGENT_TOOL, parseSessionLook, type SessionLook } from "@/features/chat/lib/agentTalk";
import { previewText } from "@/features/chat/lib/agentMapFlow";
import { asToolArgs, PARENT_AGENT, parseToolArgs, toolTitle } from "@/features/chat/lib/toolPresentation";
import { toolIcon, toolLabel } from "@/shared/lib/consts";
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import type { AgentMessageBlock, TimelineToolExecution } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { FadingLine } from "./FadingLine";
import { Expandable } from "./tool_views/FileParts";

// The talk between agents one step apart (plan 56), in its own rows between an
// answer's steps. Each is one line that opens, like any tool: a message in either
// direction is the same row and only its arrow changes, and a look into a session
// is the same row with what it searched. Rows next to each other are joined by a thin line
// (`.agent-talk-row`, styles/subagent.css), which also joins a sub-agent's
// message that woke the orchestrator to the reply in the next answer.
//
// A custom component because no prebuilt one draws a two-way message log
// inline with a chain of thought; its glyph and line follow the CoT steps'.

export function TalkRow({ icon: Icon, incoming = false, children }: { icon: LucideIcon; incoming?: boolean; children: ReactNode }) {
  return (
    <div className="agent-talk-row relative flex w-full min-w-0 gap-3">
      <span
        aria-hidden
        className={cn(
          "flex h-7 w-7 shrink-0 items-center justify-center rounded-full border",
          incoming
            ? "border-[hsl(var(--subagent-active)/0.35)] bg-[hsl(var(--subagent-active)/0.12)] text-[hsl(var(--subagent-active))]"
            : "border-border bg-muted/50 text-foreground",
        )}
      >
        <Icon className="h-3.5 w-3.5" />
      </span>
      <div className="min-w-0 flex-1 pt-1">{children}</div>
    </div>
  );
}

export const HEAD = "text-[13px] leading-5 text-muted-foreground";
/** Who a row is about: said whole on one line, the rest of the row takes what is left. */
const WHO = "max-w-[calc(100%-2rem)] shrink-0 whitespace-nowrap [overflow-clip-margin:4px] [overflow-x:clip]";
/** How much of a closed message its line can show; the width clips it sooner. */
const PREVIEW_LENGTH = 160;

/** The turning arrow of a row that opens; its trigger is the `group/row`. */
const RowChevron = () => (
  <ChevronDown
    aria-hidden
    className="h-3.5 w-3.5 shrink-0 transition-transform duration-200 group-data-[state=open]/row:rotate-180 motion-reduce:transition-none"
  />
);

/**
 * The whole line opens the row: the trigger's `::after` covers it (the line is
 * `relative`), under the agent's name, which opens that agent's panel instead.
 * A button cannot hold another, so the name stands beside the trigger.
 */
const ROW_TRIGGER =
  "group/row flex min-w-0 items-center gap-1.5 rounded-sm transition-colors hover:text-foreground focus-ring after:absolute after:inset-0 after:content-['']";

/** The other agent's name; opens its panel where the conversation knows the task. */
function AgentName({ taskId, incoming, children }: { taskId?: string; incoming?: boolean; children?: ReactNode }) {
  const tasks = useBackgroundTasksContext();
  const tone = cn("font-medium", incoming ? "text-[hsl(var(--subagent-active))]" : "text-foreground");
  if (!taskId || !tasks?.tree.tasks[taskId]) return <span className={tone}>{children}</span>;
  return (
    <button
      type="button"
      onClick={() => tasks.openTask(taskId)}
      className={cn(tone, "relative z-10 rounded-sm underline-offset-2 hover:underline focus-ring")}
    >
      {children}
    </button>
  );
}

type OtherAgent = {
  /** Null: the conversation's main agent (`isMain`), or one this view does not know. */
  name: string | null;
  isMain: boolean;
  taskId?: string;
};

/** The agent that started `ownerTaskId`: another sub-agent, or the main agent. */
function useParentAgent(ownerTaskId?: string): OtherAgent {
  const tree = useBackgroundTasksContext()?.tree;
  const parentId = ownerTaskId ? tree?.tasks[ownerTaskId]?.parentTaskId : null;
  const parent = parentId ? tree?.tasks[parentId] : undefined;
  return parent
    ? { name: toTitleCase(parent.name) ?? parent.name, isMain: false, taskId: parent.taskId }
    : { name: null, isMain: !parentId };
}

function MessageRow({ incoming, agent, text }: { incoming: boolean; agent: OtherAgent; text: string }) {
  const { t } = useTranslation("chat");
  const key = agent.name ? "named" : agent.isMain ? "main" : "any";
  return (
    <TalkRow icon={incoming ? ArrowDownLeft : ArrowUpRight} incoming={incoming}>
      <Collapsible>
        <div className={cn(HEAD, "relative flex min-w-0 items-center gap-x-2")}>
          <span className={WHO}>
            <Trans
              t={t}
              i18nKey={incoming ? `agentTalk.from.${key}` : `agentTalk.to.${key}`}
              values={{ name: agent.name ?? "" }}
              components={{ who: <AgentName taskId={agent.taskId} incoming={incoming} /> }}
            />
          </span>
          <CollapsibleTrigger aria-label={t("agentTalk.toggleMessage")} className={ROW_TRIGGER}>
            <FadingLine
              text={previewText(text, PREVIEW_LENGTH)}
              className="text-muted-foreground/80 group-data-[state=open]/row:hidden"
            />
            <RowChevron />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="min-w-0 pt-1 text-foreground outline-none [overflow-wrap:anywhere]">
          <Expandable collapsed={360}>
            <MarkdownRenderer className="text-sm leading-6" content={text} />
          </Expandable>
        </CollapsibleContent>
      </Collapsible>
    </TalkRow>
  );
}

/** A message this agent received: from a sub-agent of its own, or from the agent that started it. */
export function AgentMessageRow({ block, ownerTaskId }: { block: Pick<AgentMessageBlock, "sender" | "taskId" | "name" | "text">; ownerTaskId?: string }) {
  const parent = useParentAgent(ownerTaskId);
  const agent: OtherAgent =
    block.sender === "parent"
      ? parent
      : { name: toTitleCase(block.name) ?? block.name, isMain: false, taskId: block.taskId };
  return <MessageRow incoming agent={agent} text={block.text} />;
}

/** A finished `message_agent` or `check_session` call. */
export function AgentTalkRow({ tool, ownerTaskId }: { tool: TimelineToolExecution; ownerTaskId?: string }) {
  const args = asToolArgs(parseToolArgs(tool.argsText));
  const parent = useParentAgent(ownerTaskId);
  const tree = useBackgroundTasksContext()?.tree;
  const word = (key: string) => (typeof args?.[key] === "string" ? (args[key] as string).trim() : "");
  const isLook = tool.name === CHECK_SESSION_TOOL;
  const taskId = word(isLook ? "task_id" : "to");
  // A sub-agent without sub-agents of its own may leave `to` out: it can only mean its parent.
  const toParent = !isLook && (taskId === PARENT_AGENT || !taskId);
  const task = tree?.tasks[taskId];
  const agent: OtherAgent = toParent
    ? parent
    : { name: task ? (toTitleCase(task.name) ?? task.name) : null, isMain: false, taskId };
  if (isLook) return <SessionRow agent={agent} args={args} look={parseSessionLook(tool.result)} />;
  return <MessageRow incoming={false} agent={agent} text={word("message")} />;
}

function Chip({ children }: { children: ReactNode }) {
  return (
    // A phone's row has room for one: the last, how many steps there are.
    <span className="min-w-0 truncate rounded-full max-sm:[&:not(:last-of-type)]:hidden border border-border/70 bg-muted/40 px-2 py-0.5 text-xs leading-4">
      {children}
    </span>
  );
}

/** A look into a sub-agent's session: whose, what it searched for, and — opened — what that sub-agent did, a line each. */
function SessionRow({ agent, args, look }: { agent: OtherAgent; args: Record<string, unknown> | null; look: SessionLook }) {
  const { t } = useTranslation("chat");
  const search = typeof args?.search === "string" ? args.search.trim() : "";
  const tool = typeof args?.tool === "string" ? args.tool.trim() : "";
  const show = (["tools", "text", "errors"] as const).find((value) => value === args?.show);
  const chips = [
    typeof args?.step === "number" ? t("agentTalk.step", { number: args.step }) : null,
    search ? t("agentTalk.search", { words: search }) : null,
    tool ? toolLabel(tool) : null,
    show && !tool ? t(`agentTalk.show.${show}`) : null,
    look.total !== null ? t("agentTalk.steps", { count: look.total }) : null,
  ].filter((chip): chip is string => Boolean(chip));
  const facts = (
    <>
      {chips.map((chip) => (
        <Chip key={chip}>{chip}</Chip>
      ))}
    </>
  );
  const head = (
    <Trans
      t={t}
      i18nKey={agent.name ? "agentTalk.checked.named" : "agentTalk.checked.any"}
      values={{ name: agent.name ?? "" }}
      components={{ who: <AgentName taskId={agent.taskId} /> }}
    />
  );
  const line = cn(HEAD, "relative flex min-w-0 items-center gap-x-1.5");
  // What it did, not what it thought: its own words stay in its panel.
  const actions = look.steps.filter((step) => step.kind !== "said");
  if (!actions.length) {
    return (
      <TalkRow icon={ScanSearch}>
        <p className={line}>
          <span className={WHO}>{head}</span>
          {facts}
        </p>
      </TalkRow>
    );
  }
  return (
    <TalkRow icon={ScanSearch}>
      <Collapsible>
        <div className={line}>
          <span className={WHO}>{head}</span>
          <CollapsibleTrigger aria-label={t("agentTalk.toggleFound")} className={ROW_TRIGGER}>
            {facts}
            <RowChevron />
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent className="pt-2 outline-none">
          <Expandable collapsed={240}>
            <ol className="space-y-1 border-l border-border pl-3">
              {actions.map((step) => (
                <SessionStepRow key={step.n} step={step} />
              ))}
            </ol>
          </Expandable>
        </CollapsibleContent>
      </Collapsible>
    </TalkRow>
  );
}

/** One thing the sub-agent did, on one line. */
function SessionStepRow({ step }: { step: SessionLook["steps"][number] }) {
  const { t } = useTranslation("chat");
  const isMessage = step.tool === MESSAGE_AGENT_TOOL;
  const Icon =
    step.kind === "received" ? ArrowDownLeft : isMessage ? ArrowUpRight : (toolIcon(step.tool ?? "") ?? Wrench);
  return (
    <li className="flex min-w-0 items-center gap-2 text-[13px] leading-5 text-muted-foreground">
      <Icon className={cn("h-3.5 w-3.5 shrink-0", step.failed && "text-destructive")} aria-hidden />
      <span className="truncate">
        {step.kind === "received"
          ? t("agentTalk.received")
          : isMessage
            ? t("agentTalk.sent")
            : // The tool's text cuts long arguments short, so they may not close.
              toolTitle(step.tool ?? "", partialToolArgs(step.text).values)}
      </span>
      {step.failed ? <span className="shrink-0 text-xs text-destructive">{t("subagentStatus.failed")}</span> : null}
    </li>
  );
}
