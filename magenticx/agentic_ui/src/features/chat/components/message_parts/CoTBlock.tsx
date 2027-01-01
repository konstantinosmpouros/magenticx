import { i18n } from "@/shared/lib/i18n";
import { useTranslation } from "react-i18next";
import { formatNumber } from "@/shared/lib/i18n/format";
import { memo, useEffect, useMemo, useRef, useState } from "react";
import { motion, useReducedMotion } from "framer-motion";
import {
  Check,
  Clock,
  MessageCircleQuestion,
  Network,
  ShieldQuestion,
  ShieldX,
  Wrench,
  XCircle,
} from "lucide-react";
import {
  ChainOfThought,
  ChainOfThoughtContent,
  ChainOfThoughtHeader,
  ChainOfThoughtPeek,
  ChainOfThoughtStep,
} from "@/shared/ui/ai-elements/chain-of-thought";
import { toolIconFor } from "@/shared/lib/consts";
import { useMcpToolOriginOf } from "@/features/chat/lib/mcpToolOriginContext";
import { mcpToolName, mcpToolTitle } from "@/features/chat/lib/mcpToolPresentation";
import { isHistoryRead, LOOK_BACK_TOOL } from "@/features/chat/lib/lookBack";
import { newestSteps, shownSteps } from "@/features/chat/lib/liveSteps";
import { stepGroups, type StepRow } from "@/features/chat/lib/stepGroups";
import { isSubagentCheck } from "@/features/chat/lib/agentTalk";
import { DISCOVER_TOOLS, foundSources, LOAD_TOOLS, loadedTools, lookTitle, subjectOrigin } from "@/features/chat/lib/onDemandTools";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/shared/ui/collapsible";
import {
  asToolArgs,
  isMcpTool,
  parseToolArgs,
  replyToCommentTitle,
  REVIEW_SUGGESTIONS_TOOL,
  reviewSuggestionsTitle,
  toolMeta,
  toolTitle,
  toolTitleHint,
} from "@/features/chat/lib/toolPresentation";
import { useCommentThreadRef } from "@/features/chat/hooks/useCommentThreadRef";
import {
  isOnlyHeadline,
  liveCoTTitle,
  withoutThoughtTitle,
  workTitle,
} from "@/features/chat/lib/cotTitle";
import { FadingLine } from "./FadingLine";
import { ToolStepBody } from "./ToolCallViews";
import { LoadedToolsView } from "./tool_views/OnDemandToolViews";
import { ApprovedMark, STEP_TRIGGER, StepChevron, StepGroupRow, ThoughtRow } from "./StepRows";
import { mcpStepIcon } from "./tool_views/mcpStepIcon";
import { ExecutePanel, type ExecuteApprovalFace } from "./tool_views/ExecutePanel";
import { StepErrorLine } from "./tool_views/StepErrorLine";
import { useTaskName } from "@/features/chat/hooks/useTaskName";
import { isBeingWritten, stepFailed, streamingToolTitle } from "@/features/chat/lib/toolOutcome";
import { partialToolArgs } from "@/shared/lib/partialToolArgs";
import { ShimmeringText } from "@/shared/ui/shadcn-io/shimmering-text";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { actionsToTell, isAskUserAnswered, toTitleCase, useHitl } from "@/features/inference";
import { useApprovalSummaries } from "@/features/chat/hooks/useApprovalSummaries";
import { approvalHeadline, hasApprovalDetail } from "@/features/chat/lib/approvalPresentation";
import { HitlSummaryList } from "./HitlActionSummary";
import { cn } from "@/shared/lib/utils";
import type {
  AskUserAnswer,
  AskUserQuestion,
  ThinkingBlock,
  TimelineDelegation,
  TimelineHitlApproval,
  TimelineToolExecution,
} from "@/shared/lib/types";

// The CoT (chain-of-thought) object: one collapsible thinking block rendering
// its ordered items — thoughts, tool executions (carrying their own HITL
// approval lifecycle), and resolved HITL records. Opened, a finished thought is
// one line and same-kind steps next to each other share a row (`stepGroups`).

const toolDurationLabel = (tool: TimelineToolExecution): string | undefined => {
  if (typeof tool.startedAt !== "number" || typeof tool.endedAt !== "number") return undefined;
  const ms = tool.endedAt - tool.startedAt;
  // Zero is no timing at all (a reloaded step carries one timestamp for both).
  if (ms <= 0) return undefined;
  if (ms < 1000) return i18n.t("chat:duration.millis", { n: Math.round(ms) });
  return i18n.t("chat:duration.s", {
    s: formatNumber(ms / 1000, { minimumFractionDigits: ms < 10000 ? 1 : 0, maximumFractionDigits: ms < 10000 ? 1 : 0 }),
  });
};

const RunningToolIcon = ({ className }: { className?: string }) => (
  <Clock className={cn("animate-pulse", className)} />
);

const PendingApprovalIcon = ({ className }: { className?: string }) => (
  <ShieldQuestion className={cn("animate-pulse", className)} />
);

// The approval lifecycle lives on the tool step itself: one row tells the
// whole story — proposed (needs approval), approved + executed (result in the
// same step), or rejected (never ran).
type ToolApprovalFace = ExecuteApprovalFace;

const toolStepIcon = (
  tool: TimelineToolExecution,
  face: ToolApprovalFace,
  args?: unknown,
  mcpMark: ReturnType<typeof mcpStepIcon> | null = null,
) => {
  // Approval and failure outrank identity: a rejected `ls` must not read as a
  // successful one at a glance, so those states keep their own glyph.
  if (face === "pending") return PendingApprovalIcon;
  if (face === "rejected") return ShieldX;
  if (tool.state === "output-error") return XCircle;
  // A settled call shows what it *did* where we have a glyph for it — a column
  // of identical wrenches gives the eye nothing to scan by.
  // A tool from an MCP server carries its server's mark.
  if (tool.state === "output-available") {
    const name = isHistoryRead(tool.name, args) ? LOOK_BACK_TOOL : tool.name;
    return mcpMark ?? (toolIconFor(name, asToolArgs(args)) ?? Wrench);
  }
  return RunningToolIcon;
};

/** Tools whose step is its row alone: a read is told by its title (a failed one adds its error line). */
const TITLE_ONLY_TOOLS = new Set([
  "read_file", "user_guide", "forget", "cancel_async_task", "check_subagent", "check_session",
]);

/** A failed step keeps its own design; only its glyph turns red. */
const FailedToolIcon = ({ className }: { className?: string }) => (
  <XCircle className={cn(className, "text-destructive")} />
);

const argText = (args: unknown, key: string): string => {
  const value = asToolArgs(args)?.[key];
  return typeof value === "string" ? value : "";
};

/**
 * One tool call in the chain of thought: a row (icon, title, note, time,
 * approval state), an error line under it whenever the call failed — open or
 * not — and, opened, the tool's own view (`ToolStepBody`), height-animated. A
 * gated call looks exactly like the same tool's step: the decision is the
 * composer's approval card's; the row only carries "Needs approval". A sandbox
 * run is its row and the command panel under it.
 *
 * `place`: a `row` of the opened chain of thought has an arrow when it opens
 * and no line to the next; `nested` is one listed inside a group, so without an
 * icon or its server's name. Left out (the live peek, Deep research's activity)
 * it is a plain step joined to the next one. `sole`: the block holds nothing
 * else, so once it is finished it starts open.
 */
export const TimelineToolItem = memo(
  ({
    tool,
    runId,
    isLast = true,
    place,
    sole = false,
    inPeek = false,
  }: {
    tool: TimelineToolExecution;
    runId: string;
    isLast?: boolean;
    place?: "row" | "nested";
    sole?: boolean;
    /** In the collapsed block's preview: its pane comes and goes at once. */
    inPeek?: boolean;
  }) => {
    const { t } = useTranslation("chat");
    const [choice, setChoice] = useState<boolean | null>(null);
    const hitl = useHitl();
    const args = useMemo(() => parseToolArgs(tool.argsText), [tool.argsText]);
    const duration = toolDurationLabel(tool);
    // A reply names its document where the conversation knows the thread.
    const replyThreadId = tool.name === "reply_to_comment" ? asToolArgs(args)?.thread_id : null;
    const replyThread = useCommentThreadRef(typeof replyThreadId === "string" ? replyThreadId : null);
    // An MCP server's tool: "Tavily · Search", not `tavily__tavily_search`.
    const originOf = useMcpToolOriginOf();
    const mcpOrigin = originOf?.(tool.name) ?? null;
    // The agent looking up its own tools: the step wears the service it is about.
    const found = tool.name === DISCOVER_TOOLS ? foundSources(tool.result, originOf) : [];
    const markOrigin = mcpOrigin ?? subjectOrigin(tool.name, args, tool.result, originOf);
    const mcpLogo = markOrigin?.logo ?? null;
    const mcpSite = markOrigin?.site ?? null;
    const hasMark = markOrigin !== null;
    // One component per server, so the icon is not remounted on every render.
    const mcpMark = useMemo(
      () => (hasMark ? mcpStepIcon(mcpLogo, mcpSite) : null),
      [hasMark, mcpLogo, mcpSite],
    );
    const isMcp = mcpOrigin !== null || isMcpTool(tool.name);
    const streaming = isBeingWritten(tool, args);
    // The string values written so far, while the arguments stream: the views
    // fill in live (a command typing in, a diff building, argument rows).
    const liveArgs = useMemo(() => (streaming ? partialToolArgs(tool.argsText).values : null), [streaming, tool.argsText]);
    // A sub-agent named by the conversation's task tree ("Stop Researcher").
    const taskName = useTaskName(
      ["check_async_task", "cancel_async_task"].includes(tool.name) || isSubagentCheck(tool.name)
        ? argText(args, "task_id")
        : tool.name === "message_agent"
          ? argText(args, "to")
          : "",
    );
    const failed = stepFailed(tool);

    // "Read report.csv" rather than `read_file`; the full path on hover.
    let title = replyThread
      ? replyToCommentTitle(replyThread.path)
      : tool.name === REVIEW_SUGGESTIONS_TOOL
        ? reviewSuggestionsTitle(args, tool)
        : mcpOrigin
          ? (place === "nested" && mcpToolName(mcpOrigin.tool, mcpOrigin.serverName)) ||
            mcpToolTitle(mcpOrigin.tool, mcpOrigin.serverName)
          : place === "nested" && isMcp
            ? mcpToolName(tool.name)
            : toolTitle(tool.name, args);
    const liveTitle = streaming ? streamingToolTitle(tool.name, tool.argsText) : null;
    if (liveTitle) title = liveTitle;
    else if (taskName) {
      const key =
        isSubagentCheck(tool.name)
          ? "sessionNamed"
          : tool.name === "message_agent"
            ? "messageNamed"
            : tool.name === "check_async_task"
              ? "checkedNamed"
              : failed || tool.state !== "output-available"
                ? "stopNamed"
                : "stoppedNamed";
      title = t(`toolTitle.${key}`, { name: taskName });
    } else if (failed && tool.name === "remember") title = t("toolTitle.notSaved", { name: argText(args, "name") });
    else if (failed && tool.name === "forget") title = t("toolTitle.forgetNamed", { name: argText(args, "name") });
    else if (tool.name === DISCOVER_TOOLS) title = lookTitle(args, tool.result, originOf) ?? title;
    const titleHint = toolTitleHint(tool.name, args);
    // An MCP step's note is its query or page, read the same way on every server.
    const meta =
      failed || streaming
        ? undefined
        : found.length
          ? t("toolMeta.tools", { count: found.reduce((sum, source) => sum + source.tools, 0) })
          : toolMeta(tool.name, args, tool.result, mcpOrigin?.serverName);

    const approval = tool.approval;
    const decisionSent = approval && hitl ? hitl.isDecisionInFlight(runId, approval.id) : false;
    const face: ToolApprovalFace = !approval
      ? null
      : approval.status === "pending"
        ? decisionSent
          ? "decision-sent"
          : "pending"
        : approval.status;
    const icon =
      place === "nested" ? null : failed && !face ? FailedToolIcon : toolStepIcon(tool, face, args, mcpMark);
    const joined = { hideConnector: isLast || Boolean(place), className: place === "nested" ? "text-[13px]" : "text-sm" };
    // A refusal is no error: "Rejected" says it, and opened, whose choice it was.
    const errorLine = face === "rejected" ? null : (
      <StepErrorLine tool={tool} args={args} title={title} isMcp={isMcp} serverName={mcpOrigin?.serverName} />
    );
    // Turned down: the same view, muted, and one line saying so.
    const declined =
      face === "rejected" ? (
        <p className="text-muted-foreground text-xs">
          {approval?.reason
            ? t("cot.youDeclinedReason", { reason: approval.reason.replace(/[.\s]+$/, "") })
            : t("cot.youDeclined")}
        </p>
      ) : null;

    const row = (
      <span className="flex min-w-0 max-w-full items-center gap-2">
        <span className="truncate font-medium" title={titleHint}>
          {title}
        </span>
        {meta ? <span className="shrink-0 text-muted-foreground text-xs">{meta}</span> : null}
        {duration ? (
          <span className="shrink-0 text-muted-foreground text-xs tabular-nums">{duration}</span>
        ) : null}
        {face === "pending" ? (
          <span className="shrink-0 text-warning text-xs font-medium">{t("cot.needsApproval")}</span>
        ) : face === "decision-sent" ? (
          <span className="shrink-0 text-muted-foreground text-xs">{t("cot.decisionSent")}</span>
        ) : face === "approved" ? (
          <ApprovedMark />
        ) : face === "rejected" ? (
          <span className="shrink-0 text-destructive text-xs font-medium">{t("cot.rejected")}</span>
        ) : null}
      </span>
    );

    // A sandbox run: the terminal panel IS the step (its own header, status and
    // output, in every approval state); the column keeps a plain node so the
    // connector runs on like every other step's.
    if (tool.name === "execute") {
      return (
        <ChainOfThoughtStep icon={place === "nested" ? null : undefined} {...joined}>
          <ExecutePanel tool={tool} args={asToolArgs(liveArgs ?? args)} face={face} duration={duration ?? null} />
        </ChainOfThoughtStep>
      );
    }

    // The tools it got ready, by name, under the row: nothing more to open.
    if (tool.name === LOAD_TOOLS) {
      return (
        <ChainOfThoughtStep icon={icon} {...joined} label={row}>
          {errorLine}
          <LoadedToolsView tools={loadedTools(args, originOf)} />
        </ChainOfThoughtStep>
      );
    }

    // One service looked at is told by its row; several open to a line of marks.
    // An older chat's look back found no quotes to open to.
    const titleOnly =
      TITLE_ONLY_TOOLS.has(tool.name) ||
      isHistoryRead(tool.name, args) ||
      (tool.name === DISCOVER_TOOLS && found.length < 2);
    if (titleOnly && face !== "rejected") {
      return (
        <ChainOfThoughtStep icon={icon} {...joined} label={row}>
          {errorLine}
        </ChainOfThoughtStep>
      );
    }

    const body = (
      <div className={cn(face === "rejected" && "opacity-60")}>
        <ToolStepBody tool={tool} args={args} liveArgs={liveArgs} isMcp={isMcp} hasMeta={Boolean(meta)} />
      </div>
    );

    // Arguments still arriving show live, without waiting for a click.
    const finished = tool.state === "output-available" || tool.state === "output-error";
    const shown = (choice ?? (sole && finished)) || streaming;
    return (
      <Collapsible open={shown} onOpenChange={setChoice}>
        <ChainOfThoughtStep
          icon={icon}
          {...joined}
          label={
            <CollapsibleTrigger className={STEP_TRIGGER} aria-label={t("cot.toggleDetails", { title })}>
              {row}
              {place ? <StepChevron open={shown} /> : null}
            </CollapsibleTrigger>
          }
        >
          {errorLine}
          {inPeek ? (
            // The preview keeps the tallest it has been: a pane folding away
            // while the next file's opens would leave it a pane too tall.
            shown && <div className="pb-0.5 text-foreground">{body}</div>
          ) : (
            <CollapsibleContent className="space-y-3 pb-0.5 text-foreground outline-none">
              {declined}
              {body}
            </CollapsibleContent>
          )}
        </ChainOfThoughtStep>
      </Collapsible>
    );
  },
);
TimelineToolItem.displayName = "TimelineToolItem";

// Resolved-only record of an approval inside the Thinking block. While the
// interrupt is PENDING the timeline shows nothing — the input-bar takeover is
// the one and only approval surface (the open block's header already reads
// "Waiting for approval…"). Once resolved, this compact record keeps the
// decision visible in the settled conversation's history.
const TimelineHitlItem = memo(
  ({
    approval,
    runId,
  }: {
    approval: TimelineHitlApproval;
    runId: string;
  }) => {
    const { t } = useTranslation("chat");
    const [open, setOpen] = useState(false);
    const hitl = useHitl();
    const decisionSent = hitl ? hitl.isDecisionInFlight(runId, approval.id) : false;
    const summaries = useApprovalSummaries(approval.content);
    // A sub-agent it let start is told by its own card, beside this record.
    const told = actionsToTell(approval);
    // A batch bound to one record shows only its own action.
    const own =
      typeof approval.actionIndex === "number" && summaries[approval.actionIndex]
        ? [summaries[approval.actionIndex]]
        : told.length
          ? told.map((index) => summaries[index]).filter(Boolean)
          : summaries;
    const headline = approvalHeadline(own);
    const hasDetail = own.some(hasApprovalDetail);

    if (approval.status === "pending" && !decisionSent) {
      return null;
    }
    const rejected = approval.status === "rejected";
    const label = rejected
      ? "Rejected"
      : approval.status === "approved"
        ? "Approved"
        : "Decision sent";
    return (
      <Collapsible open={open} onOpenChange={setOpen}>
        <ChainOfThoughtStep
          icon={rejected ? ShieldX : Check}
          hideConnector
          className={cn("text-sm", rejected ? "text-destructive" : "text-success")}
          label={
            <CollapsibleTrigger
              disabled={!hasDetail}
              className="flex w-full items-center gap-2 text-left transition-colors hover:text-foreground disabled:cursor-default"
              aria-label={t("cot.toggleDetails", { title: headline })}
            >
              <span
                className={cn(
                  "shrink-0 font-medium",
                  rejected ? "text-destructive" : "text-success",
                )}
              >
                {label}
              </span>
              <span className="truncate text-muted-foreground">
                · {headline}
                {rejected && approval.reason ? ` — ${approval.reason}` : ""}
              </span>
            </CollapsibleTrigger>
          }
        >
          {hasDetail ? (
            <CollapsibleContent className="space-y-3 text-foreground outline-none">
              <HitlSummaryList summaries={own} />
            </CollapsibleContent>
          ) : null}
        </ChainOfThoughtStep>
      </Collapsible>
    );
  },
);
TimelineHitlItem.displayName = "TimelineHitlItem";

// The agent's clarifying questions (`ask_user`), once resolved: "Answered ·
// 2 questions" (or "Skipped"), opening onto each question and what was
// answered — the picks as chips, the user's own words as a quote. Like an
// approval it says nothing while pending: the takeover is asking.
const AskUserAnswerView = ({ answer }: { answer: AskUserAnswer | undefined }) => {
  const { t } = useTranslation("chat");
  if (!answer || !isAskUserAnswered(answer)) {
    return <p className="text-muted-foreground text-xs italic">{t("cot.noPreference")}</p>;
  }
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {answer.selected.map((option) => (
        <span
          key={option}
          className="inline-flex max-w-full items-center gap-1 rounded-full border border-primary/25 bg-primary/[0.07] px-2.5 py-0.5 text-foreground text-xs"
        >
          <Check aria-hidden className="size-3 shrink-0 text-primary" strokeWidth={3} />
          <span className="truncate">{option}</span>
        </span>
      ))}
      {answer.text ? (
        <p className="w-full whitespace-pre-wrap border-primary/30 border-l-2 pl-2.5 text-foreground text-sm leading-relaxed">
          {answer.text}
        </p>
      ) : null}
    </div>
  );
};

const AskUserList = ({
  questions,
  answers,
  skipped,
}: {
  questions: AskUserQuestion[];
  answers?: AskUserAnswer[];
  skipped: boolean;
}) => {
  const { t } = useTranslation("chat");
  return (
    <ol className="space-y-3">
      {questions.map((question, index) => (
        <li key={question.id} className="flex gap-2.5">
          <span
            aria-hidden
            className="mt-px flex size-5 shrink-0 items-center justify-center rounded-full bg-muted font-semibold text-[10px] text-muted-foreground tabular-nums"
          >
            {index + 1}
          </span>
          <div className="min-w-0 flex-1 space-y-1.5">
            <p className="font-medium text-foreground text-sm leading-snug">{question.question}</p>
            {skipped ? (
              <p className="text-muted-foreground text-xs italic">{t("cot.skippedToAgent")}</p>
            ) : answers ? (
              <AskUserAnswerView answer={answers.find((answer) => answer.id === question.id)} />
            ) : (
              <p className="text-muted-foreground text-xs italic">{t("cot.answerSent")}</p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
};

const TimelineAskUserItem = memo(
  ({
    approval,
    questions,
    runId,
    soleItem,
  }: {
    approval: TimelineHitlApproval;
    questions: AskUserQuestion[];
    runId: string;
    // The block holds nothing else: open on the answers straight away.
    soleItem: boolean;
  }) => {
    const { t } = useTranslation("chat");
    const [open, setOpen] = useState<boolean | null>(null);
    const hitl = useHitl();
    const decisionSent = hitl ? hitl.isDecisionInFlight(runId, approval.id) : false;
    if (approval.status === "pending" && !decisionSent) return null;

    const skipped = approval.status === "rejected";
    const count = questions.length;
    const label = skipped
      ? t("cot.skipped")
      : approval.status === "approved"
        ? t("cot.answered")
        : t("cot.answersSent");
    const detail = count === 1 ? questions[0].question : t("cot.questions", { count });
    const expanded = open ?? soleItem;
    return (
      <Collapsible open={expanded} onOpenChange={setOpen}>
        <ChainOfThoughtStep
          icon={MessageCircleQuestion}
          hideConnector
          className={cn("text-sm", skipped ? "text-muted-foreground" : "text-primary")}
          label={
            <CollapsibleTrigger
              disabled={!count}
              className="flex w-full items-center gap-2 text-left transition-colors hover:text-foreground disabled:cursor-default"
              aria-label={t("cot.toggleQuestions", { label: label.toLowerCase() })}
            >
              <span
                className={cn(
                  "shrink-0 font-medium",
                  skipped ? "text-muted-foreground" : "text-primary",
                )}
              >
                {label}
              </span>
              <span className="truncate text-muted-foreground">· {detail}</span>
            </CollapsibleTrigger>
          }
        >
          {count ? (
            <CollapsibleContent className="pt-1 text-foreground outline-none">
              <AskUserList questions={questions} answers={approval.answers} skipped={skipped} />
            </CollapsibleContent>
          ) : null}
        </ChainOfThoughtStep>
      </Collapsible>
    );
  },
);
TimelineAskUserItem.displayName = "TimelineAskUserItem";

/**
 * A sub-agent handing part of its work to a sub-agent of its own — shown where
 * it happened in the delegating agent's steps. Where the child can be opened
 * (the agent map's transcript), the row opens it.
 */
const TimelineDelegationItem = memo(
  ({
    item,
    onOpen,
  }: {
    item: TimelineDelegation;
    onOpen?: (taskId: string) => void;
  }) => {
    const { t } = useTranslation("chat");
    const title = toTitleCase(item.type) ?? t("cot.subagent");
    return (
      <ChainOfThoughtStep
        icon={Network}
        hideConnector
        className="text-sm"
        label={
          onOpen ? (
            <button
              type="button"
              onClick={() => onOpen(item.taskId)}
              className="rounded-sm text-left font-medium text-foreground underline-offset-4 hover:underline focus-ring"
              aria-label={t("cot.open", { title })}
            >
              {t("cot.delegatedTo", { title })}
            </button>
          ) : (
            <span className="font-medium text-foreground">{t("cot.delegatedTo", { title })}</span>
          )
        }
        description={item.description}
      />
    );
  },
);
TimelineDelegationItem.displayName = "TimelineDelegationItem";

type ThinkingBlockViewProps = {
  /** The steps: one thinking block, or a whole stretch of work merged into one (TimelineSequence). */
  block: ThinkingBlock;
  runId: string;
  // The run is streaming and this block is still receiving items.
  isLiveActive: boolean;
  /** What is being done now beside its steps (a sub-agent or a chart being written): its header says that. */
  doingNow?: string | null;
  /** How long it took, without the waits on the user; null when unknown. */
  ms?: number | null;
  /** The run ended here without completing: said beside what was done. */
  ended?: "cancelled" | "failed";
  open: boolean;
  onOpenChange: () => void;
  // Opens a sub-agent this block's agent delegated to (the agent map's
  // transcript); without it a delegation row is plain text.
  onOpenDelegation?: (taskId: string) => void;
};

export const CoTBlock = memo(
  ({
    block,
    runId,
    isLiveActive,
    doingNow = null,
    ms = null,
    ended,
    open,
    onOpenChange,
    onOpenDelegation,
  }: ThinkingBlockViewProps) => {
    const { t } = useTranslation("chat");
    // MCP steps are titled by their server ("Charts · Render team charts").
    const mcpOriginOf = useMcpToolOriginOf();
    // While the block runs, its header says what the latest step is doing —
    // a thought's headline, the tool in use — the way a live chain of thought
    // reads. Once done it says "Worked for 9s" and what was done, counted, or
    // "Thought for 4s" when it only thought (`workTitle`).
    const title = useMemo(
      () => (isLiveActive ? null : workTitle(block.items, ms, mcpOriginOf)),
      [isLiveActive, block.items, ms, mcpOriginOf],
    );
    const detail = [title?.detail, ended ? t(`worked.${ended}`) : null].filter(Boolean).join(" · ");
    // The counts fade in only when this block finishes in front of the user;
    // a block that was already done when it mounted shows them at once.
    const reduceMotion = useReducedMotion();
    const wasLive = useRef(isLiveActive);
    const finishedLive = wasLive.current && !isLiveActive;
    useEffect(() => {
      if (isLiveActive) wasLive.current = true;
    }, [isLiveActive]);
    const liveTitle = useMemo(
      () =>
        isLiveActive
          ? (doingNow ?? liveCoTTitle(block.items, mcpOriginOf))
          : null,
      [isLiveActive, doingNow, block.items, mcpOriginOf],
    );
    const rows = useMemo(() => (open ? stepGroups(block.items, mcpOriginOf) : []), [open, block.items, mcpOriginOf]);
    const awaitingApproval = block.items.some(
      (item) =>
        (item.kind === "hitl" && item.status === "pending") ||
        (item.kind === "tool" && item.approval?.status === "pending"),
    );
    // The agent's own questions wait on an answer, not an approval.
    const awaitingAnswer = block.items.some(
      (item) => item.kind === "hitl" && item.status === "pending" && Boolean(item.questions),
    );
    // A block that is nothing but the agent's questions has no thinking to time.
    const askedOnly =
      block.items.length > 0 &&
      block.items.every((item) => item.kind === "hitl" && Boolean(item.questions));
    const askedCount = askedOnly
      ? block.items.reduce(
          (sum, item) => sum + (item.kind === "hitl" ? (item.questions?.length ?? 0) : 0),
          0,
        )
      : 0;
    if (!block.items.length && !ended && !isLiveActive) return null;

    // One step in full: a row of the open block, or the collapsed peek.
    const renderItem = (item: (typeof block.items)[number], inPeek = false) => {
      if (item.kind === "thought") {
        return (
          <ChainOfThoughtStep
            key={item.id}
            status={isLiveActive ? "active" : "complete"}
            hideConnector
            className="text-sm"
          >
            <MarkdownRenderer
              content={
                // The header names the block; a step shows only its thought,
                // without its own title (one still only a title keeps it).
                withoutThoughtTitle(item.text) || item.text ||
                "Working..."
              }
              className="text-muted-foreground text-sm leading-relaxed"
            />
          </ChainOfThoughtStep>
        );
      }
      if (item.kind === "tool") {
        return (
          <TimelineToolItem
            key={item.id}
            tool={item}
            runId={runId}
            place={inPeek ? undefined : "row"}
            sole={!inPeek && block.items.length === 1}
            inPeek={inPeek}
          />
        );
      }
      if (item.kind === "delegation") {
        return (
          <TimelineDelegationItem
            key={item.id}
            item={item}
            onOpen={onOpenDelegation}
          />
        );
      }
      if (item.questions) {
        return (
          <TimelineAskUserItem
            key={item.id}
            approval={item}
            questions={item.questions}
            runId={runId}
            soleItem={askedOnly}
          />
        );
      }
      return (
        <TimelineHitlItem
          key={item.id}
          approval={item}
          runId={runId}
        />
      );
    };
    const renderRow = (row: StepRow, index: number) => {
      if (row.kind === "group") {
        return (
          <StepGroupRow key={row.id} group={row} sole={rows.length === 1}>
            {row.steps.map((step) => (
              <TimelineToolItem key={step.id} tool={step} runId={runId} place="nested" />
            ))}
          </StepGroupRow>
        );
      }
      // A thought is one line, unless it is still being written or is all there is to read.
      const inFull = rows.length === 1 || (isLiveActive && index === rows.length - 1);
      return row.kind === "thought" && !inFull ? (
        <ThoughtRow key={row.item.id} thought={row.item} />
      ) : (
        renderItem(row.item)
      );
    };
    // A running block, collapsed, shows its newest step under its header, and
    // the calls made side by side with it (three files at once).
    const newest = isLiveActive ? newestSteps(block.items) : [];
    // A thought that is still only its headline is already the header itself.
    // And with a card being written under the block, its steps are over: they
    // fold as that card comes, with the height the peek holds (a file's pane),
    // which would stand as a hole above the card until its launch and then move
    // it. Not while a file is still being written beside it.
    const over = doingNow !== null && !newest.some((item) => item.kind === "tool" && item.state === "input-streaming");
    const peek = over || (newest[0]?.kind === "thought" && isOnlyHeadline(newest[0].text)) ? [] : newest;

    return (
      <ChainOfThought
        className="w-full max-w-full space-y-2"
        open={open}
        onOpenChange={onOpenChange}
      >
        {/* `[&>span]:min-w-0` lets the label's flex row shrink, so a long live
            title clips to one line instead of widening the page on phones. */}
        <ChainOfThoughtHeader className="text-sm font-medium text-muted-foreground hover:text-foreground [&>span]:min-w-0">
          {isLiveActive ? (
            <ShimmeringText
              key={liveTitle ?? "reasoning"}
              text={
                awaitingAnswer
                  ? t("cot.waitingAnswer")
                  : awaitingApproval
                    ? t("cot.waitingApproval")
                    : (liveTitle ?? t("misc.reasoning"))
              }
              duration={1.1}
              pause={1.4}
              color="hsl(var(--muted-foreground))"
              shimmeringColor="#2b2d36"
              title={liveTitle ?? undefined}
              className="min-w-0 max-w-full overflow-hidden whitespace-nowrap text-sm font-medium"
            />
          ) : askedOnly ? (
            t("cot.asked", { count: askedCount })
          ) : (
            // The spaces between the parts are for the button's accessible name; the flex gap does the spacing.
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="shrink-0 tabular-nums">{title?.label}</span>
              {detail ? (
                <>
                  {" "}
                  <motion.span
                    initial={finishedLive && !reduceMotion ? { opacity: 0, x: -4 } : false}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.3, ease: "easeOut", delay: 0.1 }}
                    className="flex min-w-0 font-normal text-muted-foreground/70"
                  >
                    <FadingLine text={`· ${detail}`} />
                  </motion.span>
                </>
              ) : null}
            </span>
          )}
        </ChainOfThoughtHeader>
        {/* Named by the first of them: one more beside it adds a row, it does not change the step. */}
        <ChainOfThoughtPeek stepKey={peek[0]?.id ?? null}>
          {peek.length > 1 ? (
            <div className="space-y-2">{shownSteps(peek).map((item) => renderItem(item, true))}</div>
          ) : peek.length ? (
            renderItem(peek[0], true)
          ) : null}
        </ChainOfThoughtPeek>
        <ChainOfThoughtContent className="space-y-3">
          {/* Only what was really done, one under the other: no closing "Done" row. */}
          {rows.map(renderRow)}
        </ChainOfThoughtContent>
      </ChainOfThought>
    );
  },
);
CoTBlock.displayName = "CoTBlock";
