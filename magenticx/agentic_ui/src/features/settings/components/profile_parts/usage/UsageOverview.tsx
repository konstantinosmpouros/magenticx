import { useMemo, useState } from "react";
import { useReducedMotion } from "framer-motion";
import { ChevronRight, Gauge } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Bar, BarChart, CartesianGrid, XAxis, YAxis } from "recharts";

import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/shared/ui/chart";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import { Skeleton } from "@/shared/ui/skeleton";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { formatCompactTokens, formatModelTime, formatSeconds } from "@/shared/lib/utils";
import type { UsageSummary, UsageWindow } from "@/shared/lib/types";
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
import {
  Help,
  Segmented,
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

// Level 0 of the Usage tab, kept minimal like the rest of Settings: one
// period switch and four numbers for it (tokens, answers, time per answer,
// first token — no cost: prices are not shown anywhere in Usage), the chart
// per day, the top models and tools (each list opens in full), and the two
// ways in, conversations and agents.

type Period = "7d" | "30d" | "all";

const PERIODS: Period[] = ["7d", "30d", "all"];

/** The chart's span per period: the summary carries the last 30 days per day. */
const CHART_DAYS: Record<Period, number> = { "7d": 7, "30d": 30, all: 30 };
const TOP_MODELS = 4;

// The ? beside each number and heading (what it counts, in two or three
// lines) is "usage.overview.help.*" in the settings catalogue.
const TOP_TOOLS = 5;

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
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const reduceMotion = useReducedMotion();
  const [period, setPeriod] = useState<Period>("7d");
  const [chartMode, setChartMode] = useState<"tokens" | "time">("tokens");
  const [allModels, setAllModels] = useState(false);
  const [allTools, setAllTools] = useState(false);
  const series = useMemo(
    () => (summary ? fillDailySeries(summary.daily, 30).slice(-CHART_DAYS[period]) : []),
    [summary, period],
  );
  const periods = useMemo(
    () => PERIODS.map((value) => ({ value, label: t(`usage.overview.periods.${value}`) })),
    [t],
  );
  const tokenChart = useMemo(
    () =>
      ({
        cached: { label: t("usage.overview.chart.cached"), color: "hsl(var(--primary) / 0.28)" },
        fresh: { label: t("usage.overview.chart.fresh"), color: "hsl(var(--primary) / 0.55)" },
        output: { label: t("usage.overview.chart.output"), color: "hsl(var(--primary))" },
      }) satisfies ChartConfig,
    [t],
  );
  const timeChart = useMemo(
    () =>
      ({
        seconds: { label: t("usage.overview.chart.seconds"), color: "hsl(var(--primary))" },
      }) satisfies ChartConfig,
    [t],
  );

  if (error && !summary) return <UsageError message={error} onRetry={onRetry} />;
  if (!summary) return <OverviewSkeleton />;

  if (summary.totals.aiMessages === 0) {
    return (
      <UsageEmpty icon={Gauge} title={t("usage.overview.emptyTitle")}>
        {t("usage.overview.emptyBody")}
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
      <section className="space-y-3" aria-label={t("usage.overview.totals")}>
        <Segmented label={t("usage.overview.period")} options={periods} value={period} onChange={setPeriod} />
        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <Stat
            label={t("usage.overview.tokens")}
            value={formatCompactTokens(window.totalTokens)}
            change={change(window.totalTokens, before?.totalTokens ?? null)}
            help={t("usage.overview.help.tokens")}
          />
          <Stat
            label={t("usage.overview.answers")}
            value={format.number(window.aiMessages)}
            change={change(window.aiMessages, before?.aiMessages ?? null)}
            help={t("usage.overview.help.answers")}
          />
          <Stat
            label={t("usage.overview.timePerAnswer")}
            value={time === null ? "—" : formatModelTime(time)}
            change={change(time, before ? timePerAnswer(before) : null)}
            help={t("usage.overview.help.time")}
            slowerIsWorse
          />
          <Stat
            label={t("usage.overview.firstToken")}
            value={firstToken === null ? "—" : formatSeconds(firstToken)}
            change={change(firstToken, before ? firstTokenPerAnswer(before) : null)}
            help={t("usage.overview.help.firstToken")}
            slowerIsWorse
          />
        </div>
        <p className="px-1 text-xs text-muted-foreground">
          {[
            cache !== null ? t("usage.overview.cacheHit", { rate: formatPercent(cache) }) : null,
            period !== "30d"
              ? t("usage.overview.last30Tokens", { tokens: formatCompactTokens(summary.last30Days.totalTokens) })
              : null,
            period !== "all"
              ? t("usage.overview.allTimeTokens", { tokens: formatCompactTokens(summary.totals.totalTokens) })
              : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        <TruncationNote
          truncatedCalls={summary.last30Days.truncatedCalls}
          modelCalls={summary.last30Days.modelCalls}
          scope="last30"
        />
      </section>

      <section className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
            {t("usage.overview.perDay")}
            <Help label={t("usage.overview.perDay")} text={t("usage.overview.help.perDay")} />
            {period === "all" ? (
              <span className="text-xs font-normal text-muted-foreground">{t("usage.overview.last30")}</span>
            ) : null}
          </h3>
          <Segmented
            label={t("usage.overview.chartMetric")}
            size="sm"
            options={[
              { value: "tokens", label: t("usage.overview.tokens") },
              { value: "time", label: t("usage.overview.time") },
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
            {t("usage.overview.models")}
            <Help label={t("usage.overview.models")} text={t("usage.overview.help.models")} />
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
                      {t("usage.overview.modelTokens", { tokens: formatCompactTokens(tokens) })}
                    </span>
                    <span className="block text-[11.5px] text-muted-foreground">
                      {t("usage.calls", { count: model.calls, formatted: format.number(model.calls) })}
                      {perCall === null ? "" : ` · ${t("usage.overview.perCall", { time: formatModelTime(perCall) })}`}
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
            {t("usage.overview.tools")}
            <Help label={t("usage.overview.tools")} text={t("usage.overview.help.tools")} />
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
        <h3 className="text-base font-semibold text-foreground">{t("usage.overview.breakDown")}</h3>
        <SoftPanel className="divide-y divide-border/40 overflow-hidden">
          {openConversation ? (
            <DrillRow
              title={t("usage.overview.thisConversation")}
              detail={t("usage.overview.thisConversationDetail", {
                title: openConversation.title || t("usage.pages.untitled"),
              })}
              onClick={() => onOpenConversation(openConversation.id, openConversation.title)}
            />
          ) : null}
          <DrillRow
            title={t("usage.overview.conversations")}
            detail={[
              t("usage.overview.conversationCount", {
                count: summary.conversations,
                formatted: format.number(summary.conversations),
              }),
              summary.nearCompactionCount
                ? t("usage.overview.nearCompaction", { n: format.number(summary.nearCompactionCount) })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            onClick={onOpenConversations}
          />
          <DrillRow
            title={t("usage.overview.agents")}
            detail={[
              t("usage.overview.agentCount", {
                count: summary.agentCount,
                formatted: format.number(summary.agentCount),
              }),
              leader && leaderShare !== null
                ? t("usage.overview.leads", { name: leader.agentName, share: formatPercent(leaderShare) })
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
            onClick={onOpenAgents}
          />
        </SoftPanel>
      </section>
    </div>
  );
}
