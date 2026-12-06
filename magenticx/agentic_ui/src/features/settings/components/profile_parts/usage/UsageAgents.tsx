import { useEffect, useMemo, useState } from "react";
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
import { useUsageQuery } from "@/features/settings/hooks/useUsageQuery";
import {
  MIN_ANSWERS_FOR_RATIOS,
  cacheHitRate,
  formatPercent,
  rangeLabel,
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

const SORTS: { value: AgentSort; label: string }[] = [
  { value: "tokens", label: "Most tokens" },
  { value: "perAnswer", label: "Tokens per answer" },
  { value: "time", label: "Slowest per answer" },
  { value: "cache", label: "Most input reused" },
];

const PERIODS: { value: UsageRange; label: string }[] = [
  { value: "7d", label: "7 days" },
  { value: "30d", label: "30 days" },
  { value: "all", label: "All time" },
];

/** What the per-answer numbers mean, the same under every section. */
const PER_ANSWER_HELP = [
  ["Tokens / answer", "what one answer used on average, its sub-agents included."],
  ["Time / answer", "how long one answer took on average."],
  ["Input reused", "the share of the input the provider took from its cache instead of reading it again. Higher is cheaper and faster."],
] as const;

const GROUPS: { kind: UsageAgentKind; title: string; about: string }[] = [
  { kind: "platform", title: "Platform", about: "Agents built into the app." },
  { kind: "custom", title: "Your agents", about: "Agents you built." },
  { kind: "deleted", title: "Deleted", about: "Agents you have deleted; their past usage stays." },
];

const enoughAnswers = (agent: UsageAgentEntity) => agent.detailedAnswers >= MIN_ANSWERS_FOR_RATIOS;

function sortValue(agent: UsageAgentEntity, sort: AgentSort): number {
  if (sort === "tokens") return agent.totalTokens;
  if (!enoughAnswers(agent)) return -1;
  if (sort === "perAnswer") return ratio(agent.totalTokens, agent.answers) ?? -1;
  if (sort === "time") return timePerAnswer(agent) ?? -1;
  return cacheHitRate(agent) ?? -1;
}

const plural = (count: number, one: string, many: string) => `${count.toLocaleString()} ${count === 1 ? one : many}`;

/** A share of all tokens as words: "61% of all", "<1% of all" for a sliver. */
function shareLabel(fraction: number) {
  if (fraction > 0 && fraction < 0.01) return "<1% of all";
  return `${Math.round(fraction * 100)}% of all`;
}

/** A section heading with its ?, which explains the section and the numbers under it. */
function GroupHeading({ title, about }: { title: string; about: string }) {
  return (
    <div className="flex items-center gap-1.5">
      <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground">{title}</p>
      <HelpTip label={title} contentClassName={PREMIUM_MENU_CLASS}>
        <p>{about} Each row shows the agent's tokens and their share of all your tokens; under its name, its averages per answer.</p>
        <ul className="mt-1.5 space-y-1">
          {PER_ANSWER_HELP.map(([term, meaning]) => (
            <li key={term}>
              <span className="font-medium text-foreground">{term}</span>: {meaning}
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
          {plural(agent.answers, "answer", "answers")} · {plural(agent.conversations, "chat", "chats")}
          {agent.subagents.length ? ` · ${plural(agent.subagents.length, "sub-agent", "sub-agents")}` : ""}
        </span>
        {enoughAnswers(agent) ? (
          <span className="mt-1 flex flex-wrap gap-x-3.5 gap-y-0.5 text-[11.5px] text-muted-foreground tabular-nums">
            <span>
              <span className="font-semibold text-foreground/85">{formatCompactTokens(ratio(agent.totalTokens, agent.answers) ?? 0)}</span>{" "}
              tokens / answer
            </span>
            {perAnswerTime !== null ? (
              <span>
                <span className="font-semibold text-foreground/85">{formatModelTime(perAnswerTime)}</span> / answer
              </span>
            ) : null}
            {cacheHitRate(agent) !== null ? (
              <span>
                <span className="font-semibold text-foreground/85">{formatPercent(cacheHitRate(agent))}</span> input reused
              </span>
            ) : null}
          </span>
        ) : (
          <span className="mt-1 block text-[11.5px] text-muted-foreground/70">
            Per-answer numbers after {MIN_ANSWERS_FOR_RATIOS} answers
          </span>
        )}
      </span>
      <span className="w-[4.5rem] shrink-0 text-right sm:w-28">
        <span className="block text-sm tabular-nums text-muted-foreground">
          <span className="text-[15px] font-semibold text-foreground">{formatCompactTokens(agent.totalTokens)}</span>
          {/* A phone keeps the number alone; the share under it says what it is. */}
          <span className="hidden sm:inline"> tokens</span>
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
  const current = SORTS.find((option) => option.value === value) ?? SORTS[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={`Sort agents: ${current.label}`}
          className="inline-flex h-9 items-center gap-1.5 rounded-xl px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/40 hover:text-foreground focus-ring data-[state=open]:bg-muted/50 data-[state=open]:text-foreground"
        >
          <ArrowUpDown className="size-3.5" aria-hidden />
          {current.label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className={cn(PREMIUM_MENU_CLASS, "z-[93] w-52 rounded-xl p-1.5")}>
        <DropdownMenuLabel className="px-2 pb-1 pt-1 text-[10.5px] font-semibold uppercase tracking-[0.12em] text-muted-foreground">
          Sort agents by
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onChange(next as AgentSort)}>
          {SORTS.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} className="rounded-lg text-[13px]">
              {option.label}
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
        <Segmented label="Period" options={PERIODS} value={range} onChange={onRangeChange} />
        <div className="ml-auto flex items-center gap-1">
          {selecting ? (
            <>
              <button
                type="button"
                onClick={() => onCompare(agents.filter((agent) => selected.includes(agent.key)))}
                disabled={selected.length < 2}
                className="inline-flex h-9 items-center rounded-xl bg-primary px-3 text-xs font-semibold text-primary-foreground transition-[opacity,transform] active:scale-[0.98] focus-ring disabled:opacity-50"
              >
                Compare {selected.length ? `(${selected.length})` : ""}
              </button>
              <button
                type="button"
                onClick={stopSelecting}
                aria-label="Stop comparing"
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
                Compare
              </button>
            </>
          )}
        </div>
      </div>
      {selecting ? (
        <p className="text-xs text-muted-foreground" aria-live="polite">
          Pick two or three agents to compare ({selected.length}/{MAX_COMPARE}).
        </p>
      ) : null}

      {query.error && !query.data ? (
        <UsageError message={query.error} onRetry={query.refresh} />
      ) : !query.data ? (
        <RowsSkeleton rows={4} />
      ) : sorted.length === 0 ? (
        <UsageEmpty icon={Bot} title="No agents in this range">
          No agent answered in the {rangeLabel(range).toLowerCase()}.
        </UsageEmpty>
      ) : (
        <div className="space-y-6">
          {GROUPS.map((group) => {
            const members = sorted.filter((agent) => agent.kind === group.kind);
            if (members.length === 0) return null;
            return (
              <section key={group.kind} className="space-y-2">
                <GroupHeading title={group.title} about={group.about} />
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
