import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowUpDown, Bot, Check, ChevronRight, GitCompareArrows, X } from "lucide-react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";
import { SoftPanel } from "@/shared/ui/surfaces";
import { cn, formatCompactTokens, formatModelTime } from "@/shared/lib/utils";
import { mapIcon } from "@/shared/lib/consts";
import { getUsageAgents } from "@/shared/lib/api";
import type { UsageRange } from "@/shared/lib/api";
import type { UsageAgentEntity, UsageAgentKind } from "@/shared/lib/types";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { useUsageQuery } from "@/features/settings/hooks/useUsageQuery";
import {
  MIN_ANSWERS_FOR_RATIOS,
  cacheHitRate,
  formatPercent,
  ratio,
  timePerAnswer,
} from "@/features/settings/lib/usageMetrics";
import { RowsSkeleton, Segmented, ShareBar, TruncatedMark, UsageEmpty, UsageError } from "./UsageParts";

// Level 1b of the Usage tab: every agent the user has worked with, in three
// sections (platform, their own, deleted), kept minimal like the Overview.
// One row per agent: its total tokens and their share of all tokens on the
// right, its answers and chats under the name, and its averages per answer
// with their units on one line. A ? on each section heading says what the
// numbers mean. The top row holds the period, the sort and Compare (tick two
// or three agents to see them side by side); a row otherwise opens that
// agent's page.

const MAX_COMPARE = 3;

type AgentSort = "tokens" | "perAnswer" | "time" | "cache";

const SORTS: AgentSort[] = ["tokens", "perAnswer", "time", "cache"];

const PERIODS = ["7d", "30d", "all"] as const satisfies readonly UsageRange[];

/** What the per-answer numbers mean, the same under every section. */
const PER_ANSWER_HELP = ["tokens", "time", "reused"] as const;

const GROUPS: UsageAgentKind[] = ["platform", "custom", "deleted"];

const enoughAnswers = (agent: UsageAgentEntity) => agent.detailedAnswers >= MIN_ANSWERS_FOR_RATIOS;

function sortValue(agent: UsageAgentEntity, sort: AgentSort): number {
  if (sort === "tokens") return agent.totalTokens;
  if (!enoughAnswers(agent)) return -1;
  if (sort === "perAnswer") return ratio(agent.totalTokens, agent.answers) ?? -1;
  if (sort === "time") return timePerAnswer(agent) ?? -1;
  return cacheHitRate(agent) ?? -1;
}

/** A share of all tokens as words: "61% of all", "<1% of all" for a sliver. */
function useShareLabel() {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  return (fraction: number) =>
    fraction > 0 && fraction < 0.01
      ? t("usage.agents.shareTiny")
      : t("usage.agents.share", { percent: format.percent(Math.round(fraction * 100) / 100) });
}

/** A section heading with its ?, which explains the section and the numbers under it. */
function GroupHeading({ kind }: { kind: UsageAgentKind }) {
  const { t } = useTranslation("settings");
  const title = t(`usage.agents.groups.${kind}.title`);
  return (
    <div className="flex items-center gap-1.5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">{title}</p>
      <HelpTip label={title} contentClassName={PREMIUM_MENU_CLASS}>
        <p>
          {t(`usage.agents.groups.${kind}.about`)} {t("usage.agents.help.rows")}
        </p>
        <ul className="mt-1.5 space-y-1">
          {PER_ANSWER_HELP.map((term) => (
            <li key={term}>
              <span className="font-medium text-foreground">{t(`usage.agents.help.${term}Term`)}</span>: {t(`usage.agents.help.${term}`)}
            </li>
          ))}
        </ul>
      </HelpTip>
    </div>
  );
}

function AgentRow({
  agent,
  share,
  selecting,
  selected,
  onActivate,
}: {
  agent: UsageAgentEntity;
  share: number;
  selecting: boolean;
  selected: boolean;
  onActivate: () => void;
}) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const shareLabel = useShareLabel();
  const Icon = mapIcon(agent.icon);
  const perAnswerTime = timePerAnswer(agent);
  return (
    <button
      type="button"
      onClick={onActivate}
      aria-pressed={selecting ? selected : undefined}
      className={cn(
        "group flex w-full min-w-0 items-center gap-2.5 px-3 py-3 sm:gap-3 sm:px-4 text-left transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary/60",
        selected && "bg-primary/5",
      )}
    >
      {selecting ? (
        <span
          className={cn(
            "flex size-5 shrink-0 items-center justify-center rounded-md border transition-colors",
            selected ? "border-primary bg-primary text-primary-foreground" : "border-border bg-background",
          )}
          aria-hidden
        >
          {selected ? <Check className="size-3.5" /> : null}
        </span>
      ) : null}
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-background/70 text-foreground">
        <Icon className="size-4" aria-hidden />
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13.5px] font-semibold text-foreground">{agent.name}</span>
          {agent.truncatedCalls > 0 ? <TruncatedMark count={agent.truncatedCalls} /> : null}
        </span>
        <span className="block text-xs text-muted-foreground tabular-nums sm:truncate">
          {t("usage.answers", { count: agent.answers, formatted: format.number(agent.answers) })} ·{" "}
          {t("usage.agents.chats", { count: agent.conversations, formatted: format.number(agent.conversations) })}
          {agent.subagents.length
            ? ` · ${t("usage.agents.subagents", { count: agent.subagents.length, formatted: format.number(agent.subagents.length) })}`
            : ""}
        </span>
        {enoughAnswers(agent) ? (
          <span className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 text-[11.5px] text-muted-foreground tabular-nums">
            <span>
              <span className="font-semibold text-foreground/85">{formatCompactTokens(ratio(agent.totalTokens, agent.answers) ?? 0)}</span>{" "}
              {t("usage.agents.tokensPerAnswer")}
            </span>
            {perAnswerTime !== null ? (
              <span>
                <span className="font-semibold text-foreground/85">{formatModelTime(perAnswerTime)}</span> {t("usage.agents.perAnswer")}
              </span>
            ) : null}
            {cacheHitRate(agent) !== null ? (
              <span>
                <span className="font-semibold text-foreground/85">{formatPercent(cacheHitRate(agent))}</span> {t("usage.agents.inputReused")}
              </span>
            ) : null}
          </span>
        ) : (
          <span className="mt-1 block text-[11.5px] text-muted-foreground/70">
            {t("usage.agents.afterAnswers", { n: MIN_ANSWERS_FOR_RATIOS })}
          </span>
        )}
      </span>
      <span className="w-[4.5rem] shrink-0 text-right sm:w-28">
        <span className="block text-sm tabular-nums text-muted-foreground">
          <span className="text-[15px] font-semibold text-foreground">{formatCompactTokens(agent.totalTokens)}</span>
          {/* A phone keeps the number alone; the share under it says what it is. */}
          <span className="hidden sm:inline"> {t("usage.agents.tokens")}</span>
        </span>
        <span className="block text-[11px] tabular-nums text-muted-foreground">{shareLabel(share)}</span>
        <ShareBar fraction={share} className="mt-1.5 h-1" />
      </span>
      {selecting ? null : <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
    </button>
  );
}

/** The sort as a quiet button naming the current order; a menu picks another. */
function SortMenu({ value, onChange }: { value: AgentSort; onChange: (sort: AgentSort) => void }) {
  const { t } = useTranslation("settings");
  const current = t(`usage.agents.sorts.${value}`);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t("usage.agents.sortLabel", { sort: current })}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-ring data-[state=open]:bg-muted/50 data-[state=open]:text-foreground"
        >
          <ArrowUpDown className="size-3.5" aria-hidden />
          {current}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={cn(PREMIUM_MENU_CLASS, "z-[93] w-52 rounded-xl p-1.5")}>
        <DropdownMenuLabel className="px-2 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          {t("usage.agents.sortBy")}
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as AgentSort)}>
          {SORTS.map((option) => (
            <DropdownMenuRadioItem key={option} value={option} className="rounded-lg text-[13px]">
              {t(`usage.agents.sorts.${option}`)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function UsageAgents({
  userId,
  range,
  onRangeChange,
  refreshToken,
  onBusyChange,
  onOpenAgent,
  onCompare,
}: {
  userId: string | null;
  range: UsageRange;
  onRangeChange: (range: UsageRange) => void;
  refreshToken: number;
  onBusyChange: (busy: boolean) => void;
  onOpenAgent: (agent: UsageAgentEntity) => void;
  onCompare: (agents: UsageAgentEntity[]) => void;
}) {
  const { t } = useTranslation("settings");
  const [sort, setSort] = useState<AgentSort>("tokens");
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const query = useUsageQuery(userId ? `agents:${range}:${refreshToken}` : null, () =>
    getUsageAgents(userId ?? "", { range, kind: "all" }),
  );

  useEffect(() => onBusyChange(query.loading), [query.loading, onBusyChange]);

  const agents = useMemo(() => query.data?.items ?? [], [query.data]);
  const sorted = useMemo(() => [...agents].sort((a, b) => sortValue(b, sort) - sortValue(a, sort)), [agents, sort]);
  const allTokens = Math.max(1, agents.reduce((sum, agent) => sum + agent.totalTokens, 0));

  const toggle = (key: string) =>
    setSelected((current) =>
      current.includes(key) ? current.filter((k) => k !== key) : current.length < MAX_COMPARE ? [...current, key] : current,
    );

  const stopSelecting = () => {
    setSelecting(false);
    setSelected([]);
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented
          label={t("usage.agents.period")}
          options={PERIODS.map((value) => ({ value, label: t(`usage.agents.periods.${value}`) }))}
          value={range}
          onChange={onRangeChange}
        />
        <div className="ml-auto flex items-center gap-1">
          {selecting ? (
            <>
              <button
                type="button"
                onClick={() => onCompare(agents.filter((agent) => selected.includes(agent.key)))}
                disabled={selected.length < 2}
                className="inline-flex h-9 items-center rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground transition-[opacity,transform] active:scale-[0.98] focus-ring disabled:opacity-50"
              >
                {selected.length ? t("usage.agents.compareCount", { n: selected.length }) : t("usage.agents.compare")}
              </button>
              <button
                type="button"
                onClick={stopSelecting}
                aria-label={t("usage.agents.stopComparing")}
                className="inline-flex size-9 items-center justify-center rounded-xl bg-muted/40 text-muted-foreground transition-colors hover:text-foreground focus-ring"
              >
                <X className="size-4" aria-hidden />
              </button>
            </>
          ) : (
            <>
              <SortMenu value={sort} onChange={setSort} />
              <button
                type="button"
                onClick={() => setSelecting(true)}
                disabled={agents.length < 2}
                className="inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-ring disabled:opacity-50"
              >
                <GitCompareArrows className="size-3.5" aria-hidden />
                {t("usage.agents.compare")}
              </button>
            </>
          )}
        </div>
      </div>
      {selecting ? (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          {t("usage.agents.pick", { n: selected.length, max: MAX_COMPARE })}
        </p>
      ) : null}

      {query.error && !query.data ? (
        <UsageError message={query.error} onRetry={query.refresh} />
      ) : !query.data ? (
        <RowsSkeleton rows={4} />
      ) : sorted.length === 0 ? (
        <UsageEmpty icon={Bot} title={t("usage.agents.empty")}>
          {t("usage.agents.emptyBody", { when: t(`usage.rangeIn.${range}`) })}
        </UsageEmpty>
      ) : (
        <div className="space-y-6">
          {GROUPS.map((kind) => {
            const members = sorted.filter((agent) => agent.kind === kind);
            if (members.length === 0) return null;
            return (
              <section key={kind} className="space-y-2">
                <GroupHeading kind={kind} />
                <SoftPanel className="divide-y divide-border/40 overflow-hidden">
                  {members.map((agent) => (
                    <AgentRow
                      key={agent.key}
                      agent={agent}
                      share={agent.totalTokens / allTokens}
                      selecting={selecting}
                      selected={selected.includes(agent.key)}
                      onActivate={() => (selecting ? toggle(agent.key) : onOpenAgent(agent))}
                    />
                  ))}
                </SoftPanel>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}
