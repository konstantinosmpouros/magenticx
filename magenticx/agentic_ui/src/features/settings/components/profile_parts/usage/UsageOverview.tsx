import { useMemo, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { ArrowDownRight, ArrowUpRight, ChevronRight, Gauge, Minus } from "lucide-react";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/shared/ui/chart";
import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import { Skeleton } from "@/shared/ui/skeleton";
import { cn, formatCompactTokens, formatModelTime, formatSeconds } from "@/shared/lib/utils";
import type { UsageSummary, UsageToolBreakdown, UsageWindow } from "@/shared/lib/types";
import {
  cacheHitRate,
  describeChange,
  fillDailySeries,
  firstTokenPerAnswer,
  formatPercent,
  ratio,
  timePerAnswer,
} from "@/features/settings/lib/usageMetrics";
import { providerOfUsageModel } from "@/features/settings/lib/usageModels";
import { SoftPanel } from "@/shared/ui/surfaces";
import { ToolTable, TruncatedMark, TruncationNote, UsageEmpty, UsageError } from "./UsageParts";

// Level 0 of the Usage tab, kept minimal like the rest of Settings: one
// period switch and four numbers for it (tokens, answers, time per answer,
// first token — no cost: prices are not shown anywhere in Usage), the chart
// per day, the top models and tools (each list opens in full), and the two
// ways in, conversations and agents.

type Period = "7d" | "30d" | "all";

const PERIODS: { value: Period; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "all", label: "All time" },
];

/** The chart's span per period: the summary carries the last 30 days per day. */
const CHART_DAYS: Record<Period, number> = { "7d": 7, "30d": 30, all: 30 };
const TOP_MODELS = 4;

/** "vs last week", said once for every number that shows it. */
const VS_LAST_WEEK = "vs last week: the last 7 days against the 7 days before, (this − before) ÷ before. Shown on 7 days only.";

/** The ? beside each number and heading: what it counts, in two or three lines. */
const HELP = {
  tokens: "Every token your agents used in the period: input (what they read, cached or not) plus output (what they wrote), sub-agents included.",
  answers: "How many answers your agents gave in the period, one per reply in a chat (a retry or an edit counts again).",
  time: "Average time the models worked on one answer: all its model calls, sub-agents included, over the chosen period.",
  firstToken: "Average wait from sending to the first words of the answer appearing.",
  perDay: "Tokens: all tokens that day, split into cached input, new input and output. Time: the total time the models worked that day, summed, not an average.",
  models: "Each model's tokens and calls, all time, with its average time per call. \"Model not recorded\" is a few old calls saved without their model.",
  tools: "The tools your agents called most, all time, and how often each one failed. Show all opens time per call and output size too.",
} as const;
const TOP_TOOLS = 5;

const tokenChart = {
  cached: { label: "Cached input", color: "hsl(var(--primary) / 0.28)" },
  fresh: { label: "Fresh input", color: "hsl(var(--primary) / 0.55)" },
  output: { label: "Output", color: "hsl(var(--primary))" },
} satisfies ChartConfig;

const timeChart = {
  seconds: { label: "Model time (s)", color: "hsl(var(--primary))" },
} satisfies ChartConfig;

/** A small two-option switch (period, chart metric): the chosen one on a raised chip. */
function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
  size = "md",
}: {
  label: string;
  options: { value: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
  size?: "sm" | "md";
}) {
  return (
    <div className="inline-flex rounded-xl bg-muted/40 p-1" role="group" aria-label={label}>
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          aria-pressed={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "rounded-lg font-medium transition-colors focus-ring",
            size === "sm" ? "px-2.5 py-1 text-xs" : "px-3 py-1.5 text-[13px]",
            value === option.value
              ? "bg-background text-foreground shadow-sm"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * One of the four numbers. Its change vs the week before shows only for the
 * 7-day period (the only one with a previous window). A slower answer is the
 * one change worth a warning colour; the others stay neutral.
 */
function Stat({
  label,
  value,
  change,
  help,
  slowerIsWorse = false,
}: {
  label: string;
  value: string;
  change: { label: string; direction: "up" | "down" | "flat" } | null;
  help: string;
  slowerIsWorse?: boolean;
}) {
  const Icon = change?.direction === "up" ? ArrowUpRight : change?.direction === "down" ? ArrowDownRight : Minus;
  const warn = slowerIsWorse && change?.direction === "up";
  return (
    <SoftPanel className="flex min-w-0 flex-col px-4 py-3">
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {label}
        <Help label={label} text={help} withChange={Boolean(change)} />
      </span>
      <span className="mt-1 truncate text-[22px] font-bold tabular-nums tracking-tight text-foreground">{value}</span>
      <span className="mt-1 flex min-h-4 items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
        {change ? (
          <>
            <span className={cn("inline-flex items-center gap-0.5", warn ? "text-warning" : "text-foreground/70")}>
              <Icon className="size-3" aria-hidden />
              {change.label}
            </span>
            vs last week
          </>
        ) : null}
      </span>
    </SoftPanel>
  );
}

/** The ? beside a number or heading, in the Settings shell's dark menu style. */
function Help({ label, text, withChange = false }: { label: string; text: string; withChange?: boolean }) {
  return (
    <HelpTip label={label} contentClassName={PREMIUM_MENU_CLASS}>
      <p>{text}</p>
      {withChange ? <p className="mt-1.5">{VS_LAST_WEEK}</p> : null}
    </HelpTip>
  );
}

/** A thin bar under a row: its share of the largest one in the list. */
function Share({ fraction }: { fraction: number }) {
  return (
    <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-muted/60" aria-hidden>
      <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, Math.round(fraction * 100))}%` }} />
    </span>
  );
}

/** The row at the foot of a short list that opens it in full (and closes it again). */
function ShowAll({ open, total, noun, onToggle }: { open: boolean; total: number; noun: string; onToggle: () => void }) {
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="w-full px-4 py-2.5 text-left text-[12.5px] font-medium text-primary transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring"
    >
      {open ? "Show fewer" : `Show all ${total} ${noun}`}
    </button>
  );
}

/** One way in (a conversation, Conversations, Agents): a row with its line and ›. */
function DrillRow({ title, detail, onClick }: { title: string; detail: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="group flex w-full items-center gap-3 px-4 py-3 text-left transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring"
    >
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13.5px] font-medium text-foreground">{title}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{detail}</span>
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
    </button>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-6" aria-hidden>
      <Skeleton className="h-9 w-56 rounded-xl" />
      <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <Skeleton key={index} className="h-[5.75rem] rounded-2xl" />
        ))}
      </div>
      <Skeleton className="h-56 rounded-2xl" />
    </div>
  );
}

function ToolRows({ tools }: { tools: UsageToolBreakdown[] }) {
  const largest = Math.max(1, ...tools.map((tool) => tool.calls));
  return (
    <>
      {tools.map((tool) => {
        const failRate = ratio(tool.errors, tool.calls);
        return (
          <div key={tool.toolName} className="flex items-center gap-4 px-4 py-2.5">
            <span className="min-w-0 flex-1">
              <span className="block truncate font-mono text-[12.5px] text-foreground">{tool.toolName}</span>
              <Share fraction={tool.calls / largest} />
            </span>
            <span className="shrink-0 text-right tabular-nums">
              <span className="block text-[13px] font-semibold text-foreground">{tool.calls.toLocaleString()} calls</span>
              <span className={cn("block text-[11.5px]", tool.errors > 0 ? "text-warning" : "text-muted-foreground")}>
                {tool.errors > 0 ? `${formatPercent(failRate)} fail` : "no errors"}
              </span>
            </span>
          </div>
        );
      })}
    </>
  );
}

export function UsageOverview({
  summary,
  error,
  onRetry,
  openConversation,
  onOpenConversation,
  onOpenConversations,
  onOpenAgents,
}: {
  summary: UsageSummary | null;
  error: string | null;
  onRetry: () => void;
  openConversation: { id: string; title: string | null } | null;
  onOpenConversation: (id: string, title: string | null) => void;
  onOpenConversations: () => void;
  onOpenAgents: () => void;
}) {
  const reduceMotion = useReducedMotion();
  const [period, setPeriod] = useState<Period>("7d");
  const [chartMode, setChartMode] = useState<"tokens" | "time">("tokens");
  const [allModels, setAllModels] = useState(false);
  const [allTools, setAllTools] = useState(false);
  const series = useMemo(
    () => (summary ? fillDailySeries(summary.daily, 30).slice(-CHART_DAYS[period]) : []),
    [summary, period],
  );

  if (error && !summary) return <UsageError message={error} onRetry={onRetry} />;
  if (!summary) return <OverviewSkeleton />;

  if (summary.totals.aiMessages === 0) {
    return (
      <UsageEmpty icon={Gauge} title="No usage yet">
        Start a conversation with an agent — how much it works, how fast it answers and how well it caches will
        show up here.
      </UsageEmpty>
    );
  }

  const window: UsageWindow =
    period === "7d" ? summary.last7Days : period === "30d" ? summary.last30Days : summary.totals;
  const before = period === "7d" ? summary.previous7Days : null;
  const change = (current: number | null, previous: number | null) =>
    before ? describeChange(current, previous, "amount") : null;
  const time = timePerAnswer(window);
  const firstToken = firstTokenPerAnswer(window);
  const cache = cacheHitRate(window);

  const leader = summary.perAgent[0];
  const leaderShare = leader ? ratio(leader.totalTokens, summary.totals.totalTokens) : null;
  const models = allModels ? summary.perModel : summary.perModel.slice(0, TOP_MODELS);
  const largestModel = Math.max(1, ...summary.perModel.map((m) => m.inputTokens + m.outputTokens));
  const tools = allTools ? summary.perTool : summary.perTool.slice(0, TOP_TOOLS);

  return (
    <div className="space-y-8">
      <section className="space-y-3" aria-label="Totals">
        <Segmented label="Period" options={PERIODS} value={period} onChange={setPeriod} />
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label="Tokens"
            value={formatCompactTokens(window.totalTokens)}
            change={change(window.totalTokens, before?.totalTokens ?? null)}
            help={HELP.tokens}
          />
          <Stat
            label="Answers"
            value={window.aiMessages.toLocaleString()}
            change={change(window.aiMessages, before?.aiMessages ?? null)}
            help={HELP.answers}
          />
          <Stat
            label="Time per answer"
            value={time === null ? "—" : formatModelTime(time)}
            change={change(time, before ? timePerAnswer(before) : null)}
            help={HELP.time}
            slowerIsWorse
          />
          <Stat
            label="First token"
            value={firstToken === null ? "—" : formatSeconds(firstToken)}
            change={change(firstToken, before ? firstTokenPerAnswer(before) : null)}
            help={HELP.firstToken}
            slowerIsWorse
          />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {[
            cache !== null ? `Cache hit ${formatPercent(cache)} of input reused` : null,
            period !== "30d" ? `${formatCompactTokens(summary.last30Days.totalTokens)} tokens in the last 30 days` : null,
            period !== "all" ? `${formatCompactTokens(summary.totals.totalTokens)} all time` : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <TruncationNote
          truncatedCalls={summary.last30Days.truncatedCalls}
          modelCalls={summary.last30Days.modelCalls}
          scope="in the last 30 days"
        />
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
            Per day
            <Help label="Per day" text={HELP.perDay} />
            {period === "all" ? <span className="text-xs font-normal text-muted-foreground">last 30 days</span> : null}
          </h3>
          <Segmented
            label="Chart metric"
            size="sm"
            options={[
              { value: "tokens", label: "Tokens" },
              { value: "time", label: "Time" },
            ]}
            value={chartMode}
            onChange={setChartMode}
          />
        </div>
        <SoftPanel className="px-4 py-3">
          <ChartContainer config={chartMode === "tokens" ? tokenChart : timeChart} className="aspect-auto h-52 w-full">
            <BarChart data={series} margin={{ top: 4, right: 4, bottom: 0, left: 4 }}>
              <CartesianGrid vertical={false} strokeDasharray="3 3" />
              <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval="preserveStartEnd" minTickGap={28} />
              <YAxis
                width={44}
                tickLine={false}
                axisLine={false}
                tickFormatter={(value: number) => (chartMode === "tokens" ? formatCompactTokens(value) : `${value}s`)}
              />
              <ChartTooltip cursor={{ fill: "hsl(var(--muted) / 0.4)" }} content={<ChartTooltipContent />} />
              {chartMode === "tokens" ? (
                <>
                  <Bar dataKey="cached" stackId="t" fill="var(--color-cached)" radius={[0, 0, 3, 3]} isAnimationActive={!reduceMotion} />
                  <Bar dataKey="fresh" stackId="t" fill="var(--color-fresh)" isAnimationActive={!reduceMotion} />
                  <Bar dataKey="output" stackId="t" fill="var(--color-output)" radius={[3, 3, 0, 0]} isAnimationActive={!reduceMotion} />
                </>
              ) : (
                <Bar dataKey="seconds" fill="var(--color-seconds)" radius={[3, 3, 3, 3]} isAnimationActive={!reduceMotion} />
              )}
            </BarChart>
          </ChartContainer>
        </SoftPanel>
      </section>

      {summary.perModel.length > 0 ? (
        <section className="space-y-3">
          <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
            Models
            <Help label="Models" text={HELP.models} />
          </h3>
          <SoftPanel className="divide-y divide-border/40 overflow-hidden">
            {models.map((model) => {
              const tokens = model.inputTokens + model.outputTokens;
              const perCall = ratio(model.modelMs, model.calls);
              return (
                <div key={model.model} className="flex items-center gap-3 px-4 py-2.5">
                  <ProviderLogo providerId={providerOfUsageModel(model.model)} size="sm" />
                  <span className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-2">
                      <span className="truncate font-mono text-[12.5px] text-foreground">{model.model}</span>
                      {model.truncatedCalls > 0 ? <TruncatedMark count={model.truncatedCalls} /> : null}
                    </span>
                    <Share fraction={tokens / largestModel} />
                  </span>
                  <span className="shrink-0 text-right tabular-nums">
                    <span className="block text-[13px] font-semibold text-foreground">
                      {formatCompactTokens(tokens)} tokens
                    </span>
                    <span className="block text-[11.5px] text-muted-foreground">
                      {model.calls.toLocaleString()} {model.calls === 1 ? "call" : "calls"}
                      {perCall === null ? "" : ` · ${formatModelTime(perCall)}/call`}
                    </span>
                  </span>
                </div>
              );
            })}
            {summary.perModel.length > TOP_MODELS ? (
              <ShowAll open={allModels} total={summary.perModel.length} noun="models" onToggle={() => setAllModels((v) => !v)} />
            ) : null}
          </SoftPanel>
        </section>
      ) : null}

      {summary.perTool.length > 0 ? (
        <section className="space-y-3">
          <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
            Tools
            <Help label="Tools" text={HELP.tools} />
          </h3>
          {allTools ? (
            // In full: the detailed table (calls, errors, time per call, output size).
            <div className="space-y-2">
              <ToolTable tools={summary.perTool} />
              <SoftPanel className="overflow-hidden">
                <ShowAll open total={summary.perTool.length} noun="tools" onToggle={() => setAllTools(false)} />
              </SoftPanel>
            </div>
          ) : (
            <SoftPanel className="divide-y divide-border/40 overflow-hidden">
              <ToolRows tools={tools} />
              {summary.perTool.length > TOP_TOOLS ? (
                <ShowAll open={false} total={summary.perTool.length} noun="tools" onToggle={() => setAllTools(true)} />
              ) : null}
            </SoftPanel>
          )}
        </section>
      ) : null}

      <section className="space-y-3">
        <h3 className="text-base font-semibold text-foreground">Break it down</h3>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {openConversation ? (
            <DrillRow
              title="This conversation"
              detail={`${openConversation.title || "Untitled conversation"} — context, agents and every answer`}
              onClick={() => onOpenConversation(openConversation.id, openConversation.title)}
            />
          ) : null}
          <DrillRow
            title="Conversations"
            detail={`${summary.conversations.toLocaleString()} conversations${
              summary.nearCompactionCount ? ` · ${summary.nearCompactionCount} near compaction` : ""
            }`}
            onClick={onOpenConversations}
          />
          <DrillRow
            title="Agents"
            detail={`${summary.agentCount} ${summary.agentCount === 1 ? "agent" : "agents"}${
              leader && leaderShare !== null ? ` · ${leader.agentName} leads (${formatPercent(leaderShare)})` : ""
            }`}
            onClick={onOpenAgents}
          />
        </SoftPanel>
      </section>
    </div>
  );
}
