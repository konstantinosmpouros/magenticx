import { useEffect, useMemo, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { ArrowUpRight, Bot, Scissors, Shrink, Wrench } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Area, AreaChart, CartesianGrid, ReferenceDot, ReferenceLine, XAxis, YAxis } from "recharts";

import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/shared/ui/chart";
import { Skeleton } from "@/shared/ui/skeleton";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { formatCompactTokens, formatModelTime, formatSeconds } from "@/shared/lib/utils";
import { getUsageConversation } from "@/shared/lib/api";
import type { UsageAgentGroup, UsageAnswerPoint } from "@/shared/lib/types";
import { useUsageQuery } from "@/features/settings/hooks/useUsageQuery";
import { cacheHitRate, contextFill, formatPercent, ratio, timePerAnswer } from "@/features/settings/lib/usageMetrics";
import { SoftPanel } from "@/shared/ui/surfaces";
import {
  CoverageNote,
  HelpHeading,
  Share,
  ShowAll,
  Stat,
  ToolRows,
  ToolTable,
  TruncatedMark,
  TruncationNote,
  UsageEmpty,
  UsageError,
} from "./UsageParts";

// Level 2a of the Usage tab: one conversation, laid out like the Overview so
// the two read as one design. Four numbers (tokens, input reused, time per
// answer, first token — no cost), how full the main agent's context got along
// the branch the chat opens on, who did the work (main agent, sub-agents and
// compaction, by model), the tools it called, and the answers on that branch.
// Each list shows its top rows and opens in full; each heading's ? says what
// it counts instead of a paragraph under it. Spend covers every answer,
// replaced ones included; context and answers follow the open branch.

// A drop of more than this between consecutive answers is read as compaction:
// the summarizer replaced older messages with a summary. Inferred, so the ?
// says "where it was summarised" rather than claiming a logged event.
const COMPACTION_DROP = 0.3;

const TOP_GROUPS = 4;
const TOP_TOOLS = 5;
const TOP_ANSWERS = 4;

// The ? beside each number and heading (what it counts, in a line or two) is
// "usage.conversation.help.*" in the settings catalogue.

type ContextPoint = { index: number; label: string; tokens: number; compacted: boolean };

function contextSeries(branch: UsageAnswerPoint[]): ContextPoint[] {
  const points: ContextPoint[] = [];
  branch.forEach((answer, position) => {
    if (answer.contextTokens === null) return;
    const previous = points[points.length - 1];
    points.push({
      index: position + 1,
      label: `#${position + 1}`,
      tokens: answer.contextTokens,
      compacted: Boolean(previous && answer.contextTokens < previous.tokens * (1 - COMPACTION_DROP)),
    });
  });
  return points;
}

/** Average first-token wait over the answers on the branch that measured one. */
function branchFirstToken(branch: UsageAnswerPoint[]): number | null {
  const measured = branch.filter((answer) => answer.firstTokenMs !== null);
  return ratio(
    measured.reduce((sum, answer) => sum + (answer.firstTokenMs ?? 0), 0),
    measured.length,
  );
}

/** One agent × model: name and model on the left with its share, tokens and calls · time on the right. */
function WorkRow({
  group,
  largest,
  onOpenAgent,
}: {
  group: UsageAgentGroup;
  largest: number;
  onOpenAgent: (group: UsageAgentGroup) => void;
}) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const tokens = group.inputTokens + group.outputTokens;
  const canOpen = group.scope === "main" && Boolean(group.agentId);
  const name = <span className="truncate text-[13.5px] font-medium text-foreground">{group.agentName}</span>;
  return (
    <div className="flex items-center gap-3 px-4 py-2.5">
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          {group.scope === "subagent" ? (
            <span className="shrink-0 text-muted-foreground" aria-hidden>↳</span>
          ) : group.scope === "compaction" ? (
            <Shrink className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          ) : null}
          {canOpen ? (
            <button
              type="button"
              onClick={() => onOpenAgent(group)}
              aria-label={t("usage.openAgent", { name: group.agentName })}
              className="min-w-0 truncate rounded-md text-left hover:underline focus-ring"
            >
              {name}
            </button>
          ) : (
            name
          )}
          {group.model ? (
            <span className="min-w-0 truncate font-mono text-[11.5px] text-muted-foreground">{group.model}</span>
          ) : null}
          {group.truncatedCalls > 0 ? <TruncatedMark count={group.truncatedCalls} /> : null}
        </span>
        <Share fraction={tokens / largest} />
      </span>
      <span className="shrink-0 text-right tabular-nums">
        <span className="block text-[13px] font-semibold text-foreground">
          {t("usage.tokensValue", { tokens: formatCompactTokens(tokens) })}
        </span>
        <span className="block text-[11.5px] text-muted-foreground">
          {t("usage.calls", { count: group.calls, formatted: format.number(group.calls) })}
          {group.modelMs > 0 ? ` · ${formatModelTime(group.modelMs)}` : ""}
        </span>
      </span>
    </div>
  );
}

/** One answer: its spend and waits, who gave it and when, and how full the context was after it. */
function AnswerRow({ answer, position }: { answer: UsageAnswerPoint; position: number }) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const fill = contextFill(answer.contextTokens, answer.contextWindow);
  const when = answer.createdAt ? new Date(answer.createdAt) : null;
  const figures = [
    t("usage.tokensValue", { tokens: formatCompactTokens(answer.inputTokens + answer.outputTokens) }),
    answer.modelMs !== null ? formatModelTime(answer.modelMs) : null,
    answer.firstTokenMs !== null
      ? t("usage.conversation.firstTokenFigure", { time: formatSeconds(answer.firstTokenMs) })
      : null,
  ].filter(Boolean);
  const who = [
    answer.agentName,
    answer.model,
    when ? format.dateTime(when, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : null,
  ].filter(Boolean);
  return (
    <div className="flex min-w-0 items-center gap-3 px-4 py-2.5">
      <span className="w-8 shrink-0 text-xs tabular-nums text-muted-foreground">#{position}</span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13px] text-foreground tabular-nums">{figures.join(" · ")}</span>
          {answer.truncatedCalls ? <TruncatedMark count={answer.truncatedCalls} /> : null}
        </span>
        {who.length ? (
          <span className="mt-0.5 block truncate text-[11.5px] text-muted-foreground">{who.join(" · ")}</span>
        ) : null}
      </span>
      {fill !== null ? (
        <span className="shrink-0 text-right tabular-nums">
          <span className="block text-[11px] text-muted-foreground">{t("usage.conversation.context")}</span>
          <span className="block text-[13px] font-semibold text-foreground">{formatPercent(fill)}</span>
        </span>
      ) : null}
    </div>
  );
}

function DetailSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <Skeleton className="h-9 w-64 rounded-xl" />
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-[5.75rem] rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-60 rounded-2xl" />
      <Skeleton className="h-40 rounded-2xl" />
    </div>
  );
}

export function UsageConversationDetail({
  userId,
  conversationId,
  refreshToken,
  onBusyChange,
  onOpenChat,
  onOpenAgent,
}: {
  userId: string | null;
  conversationId: string;
  /** Bumped by the panel's refresh button to reload this page. */
  refreshToken: number;
  onBusyChange: (busy: boolean) => void;
  onOpenChat: (conversationId: string) => void;
  onOpenAgent: (group: UsageAgentGroup) => void;
}) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const reduceMotion = useReducedMotion();
  const [allGroups, setAllGroups] = useState(false);
  const [allTools, setAllTools] = useState(false);
  const [allAnswers, setAllAnswers] = useState(false);
  const query = useUsageQuery(userId ? `conversation:${conversationId}:${refreshToken}` : null, () =>
    getUsageConversation(userId ?? "", conversationId),
  );
  useEffect(() => onBusyChange(query.loading), [query.loading, onBusyChange]);
  const detail = query.data;
  const points = useMemo(() => (detail ? contextSeries(detail.branch) : []), [detail]);
  const contextChart = useMemo(
    () =>
      ({
        tokens: { label: t("usage.conversation.chartContext"), color: "hsl(var(--primary))" },
      }) satisfies ChartConfig,
    [t],
  );

  if (query.error && !detail) return <UsageError message={query.error} onRetry={query.refresh} />;
  if (!detail) return <DetailSkeleton />;

  const window = detail.branch.reduce<number | null>((found, a) => a.contextWindow ?? found, null);
  const compaction = detail.branch.reduce<number | null>((found, a) => a.compactionPercent ?? found, null);
  const perAnswer = timePerAnswer(detail);
  const firstToken = branchFirstToken(detail.branch);
  const reused = cacheHitRate(detail);
  const newestFirst = detail.branch.map((answer, index) => ({ answer, position: index + 1 })).reverse();
  const answers = allAnswers ? newestFirst : newestFirst.slice(0, TOP_ANSWERS);
  const groups = allGroups ? detail.groups : detail.groups.slice(0, TOP_GROUPS);
  const largestGroup = Math.max(1, ...detail.groups.map((g) => g.inputTokens + g.outputTokens));
  const tools = detail.tools.slice(0, TOP_TOOLS);
  const chartNote = [
    window ? t("usage.conversation.window", { tokens: formatCompactTokens(window) }) : null,
    window && compaction ? t("usage.conversation.summarisedAt", { percent: formatPercent(compaction / 100) }) : null,
  ].filter(Boolean);

  return (
    <div className="space-y-8">
      <section className="space-y-3" aria-label={t("usage.conversation.totals")}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground tabular-nums">
            {t("usage.answers", { count: detail.answers, formatted: format.number(detail.answers) })}
            {detail.replaced
              ? ` · ${t("usage.conversation.replaced", { n: format.number(detail.replaced) })}`
              : ""}
          </p>
          <button
            type="button"
            onClick={() => onOpenChat(detail.id)}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-muted/40 px-3 text-xs font-semibold text-foreground transition-colors hover:bg-muted/60 focus-ring"
          >
            {t("usage.conversation.openChat")}
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden />
          </button>
        </div>
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <Stat
            label={t("usage.conversation.tokens")}
            value={formatCompactTokens(detail.totalTokens)}
            hint={t("usage.conversation.inOut", {
              input: formatCompactTokens(detail.inputTokens),
              output: formatCompactTokens(detail.outputTokens),
            })}
            help={t("usage.conversation.help.tokens")}
          />
          <Stat
            label={t("usage.conversation.inputReused")}
            value={reused === null ? null : formatPercent(reused)}
            hint={t("usage.conversation.fromCache")}
            help={t("usage.conversation.help.reused")}
          />
          <Stat
            label={t("usage.conversation.timePerAnswer")}
            value={perAnswer === null ? null : formatModelTime(perAnswer)}
            hint={`${t("usage.modelCalls", { count: detail.modelCalls, formatted: format.number(detail.modelCalls) })}${
              detail.callsComplete ? "" : ` · ${t("usage.conversation.partial")}`
            }`}
            help={t("usage.conversation.help.time")}
          />
          <Stat
            label={t("usage.conversation.firstToken")}
            value={firstToken === null ? null : formatSeconds(firstToken)}
            hint={t("usage.conversation.averageWait")}
            help={t("usage.conversation.help.firstToken")}
          />
        </div>
        <TruncationNote truncatedCalls={detail.truncatedCalls} modelCalls={detail.modelCalls} scope="conversation" />
      </section>

      <section className="space-y-3">
        <HelpHeading title={t("usage.conversation.chartContext")} help={t("usage.conversation.help.context")} />
        {points.length < 2 ? (
          <UsageEmpty icon={Scissors} title={t("usage.conversation.notEnough")}>
            {t("usage.conversation.notEnoughBody")}
          </UsageEmpty>
        ) : (
          <SoftPanel className="space-y-2 px-4 py-3">
            <ChartContainer config={contextChart} className="aspect-auto h-52 w-full">
              <AreaChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 4 }}>
                <CartesianGrid vertical={false} strokeDasharray="3 3" />
                <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} />
                <YAxis
                  width={44}
                  tickLine={false}
                  axisLine={false}
                  domain={[0, window ?? "auto"]}
                  tickFormatter={(value: number) => formatCompactTokens(value)}
                />
                <ChartTooltip content={<ChartTooltipContent />} />
                {window ? <ReferenceLine y={window} stroke="hsl(var(--muted-foreground))" strokeDasharray="4 4" /> : null}
                {window && compaction ? (
                  <ReferenceLine y={(window * compaction) / 100} stroke="hsl(var(--warning))" strokeDasharray="2 4" />
                ) : null}
                <Area
                  dataKey="tokens"
                  type="monotone"
                  stroke="var(--color-tokens)"
                  fill="var(--color-tokens)"
                  fillOpacity={0.15}
                  strokeWidth={2}
                  isAnimationActive={!reduceMotion}
                />
                {points
                  .filter((point) => point.compacted)
                  .map((point) => (
                    <ReferenceDot key={point.index} x={point.label} y={point.tokens} r={4} fill="hsl(var(--warning))" stroke="none" />
                  ))}
              </AreaChart>
            </ChartContainer>
            {chartNote.length ? (
              <p className="text-xs text-muted-foreground tabular-nums">{chartNote.join(" · ")}</p>
            ) : null}
          </SoftPanel>
        )}
      </section>

      <section className="space-y-3">
        <HelpHeading title={t("usage.conversation.work")} help={t("usage.conversation.help.work")} />
        {detail.groups.length === 0 ? (
          <UsageEmpty icon={Bot} title={t("usage.conversation.noSplit")}>
            {t("usage.conversation.noSplitBody")}
          </UsageEmpty>
        ) : (
          <SoftPanel className="divide-y divide-border/40 overflow-hidden">
            {groups.map((group) => (
              <WorkRow
                key={`${group.scope}:${group.agentId ?? ""}:${group.agentName}:${group.model ?? ""}`}
                group={group}
                largest={largestGroup}
                onOpenAgent={onOpenAgent}
              />
            ))}
            {detail.groups.length > TOP_GROUPS ? (
              <ShowAll open={allGroups} total={detail.groups.length} noun="agents" onToggle={() => setAllGroups((v) => !v)} />
            ) : null}
          </SoftPanel>
        )}
        <CoverageNote detailed={detail.detailedAnswers} total={detail.answers} />
      </section>

      <section className="space-y-3">
        <HelpHeading title={t("usage.conversation.tools")} help={t("usage.conversation.help.tools")} />
        {detail.tools.length === 0 ? (
          <UsageEmpty icon={Wrench} title={t("usage.noTools")}>
            {t("usage.noToolsBody")}
          </UsageEmpty>
        ) : allTools ? (
          // In full: the detailed table (calls, errors, time per call, output size), as on the Overview.
          <div className="space-y-2">
            <ToolTable tools={detail.tools} />
            <SoftPanel className="overflow-hidden">
              <ShowAll open total={detail.tools.length} noun="tools" onToggle={() => setAllTools(false)} />
            </SoftPanel>
          </div>
        ) : (
          <SoftPanel className="divide-y divide-border/40 overflow-hidden">
            <ToolRows tools={tools} />
            {detail.tools.length > TOP_TOOLS ? (
              <ShowAll open={false} total={detail.tools.length} noun="tools" onToggle={() => setAllTools(true)} />
            ) : null}
          </SoftPanel>
        )}
      </section>

      {newestFirst.length > 0 ? (
        <section className="space-y-3">
          <HelpHeading
            title={t("usage.conversation.answers")}
            help={`${t("usage.conversation.help.answers")}${
              detail.branchTruncated ? ` ${t("usage.conversation.help.answersTruncated")}` : ""
            }`}
          />
          <SoftPanel className="divide-y divide-border/40 overflow-hidden">
            {answers.map(({ answer, position }) => (
              <AnswerRow key={answer.id} answer={answer} position={position} />
            ))}
            {newestFirst.length > TOP_ANSWERS ? (
              <ShowAll open={allAnswers} total={newestFirst.length} noun="answers" onToggle={() => setAllAnswers((v) => !v)} />
            ) : null}
          </SoftPanel>
        </section>
      ) : null}
    </div>
  );
}
