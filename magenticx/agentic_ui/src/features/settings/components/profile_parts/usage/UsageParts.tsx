import type { ReactNode } from "react";
import type { ParseKeys } from "i18next";
import type { LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowDownRight,
  ArrowUpRight,
  Info,
  Layers,
  Minus,
  Shrink,
  Wand2,
  Wrench,
} from "lucide-react";

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { useFormatters } from "@/shared/hooks/useFormatters";
import { cn, formatCompactTokens, formatModelTime, formatSeconds } from "@/shared/lib/utils";
import type { UsageRange } from "@/shared/lib/api";
import type { UsageAgentGroup, UsageAgentKind, UsageToolBreakdown } from "@/shared/lib/types";
import {
  RANGE_VALUES,
  rangeLabel,
  contextFill,
  formatPercent,
  ratio,
  toolAvgDuration,
  toolAvgOutput,
  toolErrorRate,
  truncationRate,
} from "@/features/settings/lib/usageMetrics";
import { SoftPanel } from "@/shared/ui/surfaces";
import { HelpTip } from "@/shared/ui/help-tip";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";

// The pieces every page of the Usage tab is built from, so the Overview, the
// lists and the two drill-downs read as one design: tiles, ranking bars, the
// agent × model table, the context fill bar, and the loading / empty / error
// states. Same surfaces as the rest of settings (SoftPanel, eyebrow labels).
// The minimal set (Stat, Help, Share, ShowAll, ToolRows) was the Overview's
// own; it lives here since one conversation's page shares it.

const EYEBROW = "text-[11px] font-semibold uppercase tracking-[0.2em] text-muted-foreground";

type SettingsKey = ParseKeys<"settings">;

/** The ? beside a number or heading, in the Settings shell's dark menu style. */
export function Help({ label, text, withChange = false }: { label: string; text: string; withChange?: boolean }) {
  const { t } = useTranslation("settings");
  return (
    <HelpTip label={label} contentClassName={PREMIUM_MENU_CLASS}>
      <p>{text}</p>
      {/* "vs last week", said once for every number that shows it. */}
      {withChange ? <p className="mt-1.5">{t("usage.vsLastWeekHelp")}</p> : null}
    </HelpTip>
  );
}

/** A section heading with its ?, as the Overview's Models and Tools have. */
export function HelpHeading({ title, help, children }: { title: string; help: string; children?: ReactNode }) {
  return (
    <h3 className="flex items-center gap-2 text-base font-semibold text-foreground">
      {title}
      <Help label={title} text={help} />
      {children}
    </h3>
  );
}

/**
 * One big number with its ? and a small line under it: its change vs the week
 * before (Overview, 7 days only) or a hint. A slower answer is the one change
 * worth a warning colour; the others stay neutral. A missing value leaves the
 * number out rather than printing a dash.
 */
export function Stat({
  label,
  value,
  help,
  change = null,
  hint,
  slowerIsWorse = false,
}: {
  label: string;
  value: string | null;
  help: string;
  change?: { label: string; direction: "up" | "down" | "flat" } | null;
  hint?: string;
  slowerIsWorse?: boolean;
}) {
  const { t } = useTranslation("settings");
  const Icon = change?.direction === "up" ? ArrowUpRight : change?.direction === "down" ? ArrowDownRight : Minus;
  const warn = slowerIsWorse && change?.direction === "up";
  return (
    <SoftPanel className="flex min-w-0 flex-col px-4 py-3">
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span className="truncate">{label}</span>
        <Help label={label} text={help} withChange={Boolean(change)} />
      </span>
      {value === null ? (
        <span className="mt-1 h-[33px]" aria-hidden />
      ) : (
        <span className="mt-1 truncate text-[22px] font-bold tabular-nums tracking-tight text-foreground">{value}</span>
      )}
      <span className="mt-1 flex min-h-4 min-w-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
        {change ? (
          <>
            <span className={cn("inline-flex items-center gap-0.5", warn ? "text-warning" : "text-foreground/70")}>
              <Icon className="size-3" aria-hidden />
              {change.label}
            </span>
            {t("usage.vsLastWeek")}
          </>
        ) : hint ? (
          <span className="truncate">{hint}</span>
        ) : null}
      </span>
    </SoftPanel>
  );
}

/** A thin bar under a list row: its share of the largest one in the list. */
export function Share({ fraction }: { fraction: number }) {
  return (
    <span className="mt-1.5 block h-[3px] overflow-hidden rounded-full bg-muted/60" aria-hidden>
      <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, Math.round(fraction * 100))}%` }} />
    </span>
  );
}

/** What a ShowAll row counts: its "Show all N …" sentence is one key per noun. */
export type ShowAllNoun = "agents" | "tools" | "models" | "conversations" | "answers";

/** The row at the foot of a short list that opens it in full (and closes it again). */
export function ShowAll({
  open,
  total,
  noun,
  onToggle,
}: {
  open: boolean;
  total: number;
  noun: ShowAllNoun;
  onToggle: () => void;
}) {
  const { t } = useTranslation("settings");
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="w-full px-4 py-2.5 text-left text-[12.5px] font-medium text-primary transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring"
    >
      {open ? t("usage.showFewer") : t(`usage.showAll.${noun}`, { n: total })}
    </button>
  );
}

/** The short tools list: name, share bar, calls and how often they failed. */
export function ToolRows({ tools }: { tools: UsageToolBreakdown[] }) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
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
              <span className="block text-[13px] font-semibold text-foreground">
                {t("usage.calls", { count: tool.calls, formatted: format.number(tool.calls) })}
              </span>
              <span className={cn("block text-[11.5px]", tool.errors > 0 ? "text-warning" : "text-muted-foreground")}>
                {tool.errors > 0 ? t("usage.failRate", { rate: formatPercent(failRate) }) : t("usage.noErrors")}
              </span>
            </span>
          </div>
        );
      })}
    </>
  );
}

export function KpiTile({
  label,
  value,
  hint,
  change,
}: {
  label: string;
  value: string;
  hint?: string;
  change?: { label: string; direction: "up" | "down" | "flat" } | null;
}) {
  const ChangeIcon = change?.direction === "up" ? ArrowUpRight : change?.direction === "down" ? ArrowDownRight : Minus;
  return (
    <SoftPanel className="flex min-w-0 flex-col gap-1 px-4 py-3">
      <p className={EYEBROW}>{label}</p>
      <p className="mt-1 truncate text-2xl font-semibold tracking-tight text-foreground tabular-nums">{value}</p>
      <div className="flex min-h-[1.25rem] items-center gap-2 text-xs text-muted-foreground">
        {change ? (
          <span className="inline-flex items-center gap-0.5 rounded-md bg-background/70 px-1.5 py-0.5 font-medium tabular-nums text-foreground">
            <ChangeIcon className="h-3 w-3" aria-hidden />
            {change.label}
          </span>
        ) : null}
        {hint ? <span className="truncate">{hint}</span> : null}
      </div>
    </SoftPanel>
  );
}

/** A small two-option switch (a period, a chart metric): the chosen one on a raised chip. */
export function Segmented<T extends string>({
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

export function RangeSelect({ value, onChange }: { value: UsageRange; onChange: (range: UsageRange) => void }) {
  const { t } = useTranslation("settings");
  return (
    <Select value={value} onValueChange={(next) => onChange(next as UsageRange)}>
      <SelectTrigger
        aria-label={t("usage.timeRange")}
        className="h-9 w-auto min-w-[9.5rem] gap-2 rounded-xl border-border/60 bg-background/60 px-3 text-xs font-medium"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className={`${PREMIUM_MENU_CLASS} z-[90] rounded-xl border border-border/60 bg-popover text-foreground shadow-lg`}>
        {RANGE_VALUES.map((range) => (
          <SelectItem key={range} value={range} className="rounded-lg text-xs">
            {rangeLabel(range)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** A share of the largest value, drawn with transform so it never reflows. */
export function ShareBar({ fraction, className }: { fraction: number; className?: string }) {
  const clamped = Math.min(Math.max(fraction, 0), 1);
  return (
    <div className={cn("h-1.5 overflow-hidden rounded-full bg-background/70", className)} aria-hidden>
      <div
        className="h-full w-full origin-left rounded-full bg-primary/70 transition-transform duration-300 ease-out motion-reduce:transition-none"
        style={{ transform: `scaleX(${Math.max(clamped, 0.02)})` }}
      />
    </div>
  );
}

/** How full a conversation's context window was on its last answer. */
export function FillBar({ tokens, window }: { tokens: number | null; window: number | null }) {
  const { t } = useTranslation("settings");
  const fill = contextFill(tokens, window);
  if (fill === null) return <span className="text-xs text-muted-foreground">—</span>;
  const tone = fill >= 0.87 ? "bg-destructive" : fill >= 0.7 ? "bg-warning" : "bg-primary";
  return (
    <span className="flex items-center gap-2" title={t("usage.fillOf", { used: formatCompactTokens(tokens ?? 0), total: formatCompactTokens(window ?? 0) })}>
      <span className="h-1.5 w-14 overflow-hidden rounded-full bg-background/70" aria-hidden>
        <span className={cn("block h-full w-full origin-left rounded-full", tone)} style={{ transform: `scaleX(${fill})` }} />
      </span>
      <span className="w-9 text-right text-xs tabular-nums text-muted-foreground">{formatPercent(fill)}</span>
    </span>
  );
}

const KIND_META: Record<UsageAgentKind, { label: SettingsKey; icon: LucideIcon; tone: string }> = {
  platform: { label: "usage.kind.platform", icon: Layers, tone: "bg-primary/10 text-primary" },
  custom: { label: "usage.kind.custom", icon: Wand2, tone: "bg-accent text-accent-foreground" },
  deleted: { label: "usage.kind.deleted", icon: Archive, tone: "bg-muted text-muted-foreground" },
};

export function AgentKindBadge({ kind }: { kind: UsageAgentKind }) {
  const { t } = useTranslation("settings");
  const meta = KIND_META[kind];
  return (
    <span className={cn("inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium", meta.tone)}>
      <meta.icon className="h-3 w-3" aria-hidden />
      {t(meta.label)}
    </span>
  );
}

/**
 * Where tokens went: main agent and each sub-agent, by model. Used by one
 * conversation and by one agent. On a phone the numbers wrap under the name.
 */
export function AgentGroupTable({
  groups,
  onOpenAgent,
}: {
  groups: UsageAgentGroup[];
  onOpenAgent?: (group: UsageAgentGroup) => void;
}) {
  const { t } = useTranslation("settings");
  const largest = Math.max(1, ...groups.map((g) => g.inputTokens + g.outputTokens));
  return (
    <SoftPanel className="divide-y divide-border/40 overflow-hidden">
      <div className="hidden grid-cols-[minmax(0,1fr)_4rem_5rem_4.5rem_4.5rem] gap-3 px-5 py-2.5 sm:grid">
        {(["agentModel", "calls", "tokens", "cached", "time"] as const).map((heading, index) => (
          <span key={heading} className={cn(EYEBROW, index > 0 && "text-right")}>
            {t(`usage.table.${heading}`)}
          </span>
        ))}
      </div>
      {groups.map((group) => {
        const tokens = group.inputTokens + group.outputTokens;
        const name = (
          <span className="flex min-w-0 items-center gap-2">
            {group.scope === "subagent" ? (
              <span className="shrink-0 text-muted-foreground" aria-hidden>↳</span>
            ) : group.scope === "compaction" ? (
              <Shrink className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            ) : null}
            <span className="truncate text-sm font-medium text-foreground">
              {group.agentName}
              {group.scope === "main" ? <span className="text-muted-foreground"> {t("usage.main")}</span> : null}
            </span>
            {group.model ? (
              <span className="shrink-0 rounded-md bg-background/70 px-1.5 py-0.5 font-mono text-[11px] text-muted-foreground">
                {group.model}
              </span>
            ) : null}
            {group.truncatedCalls > 0 ? <TruncatedMark count={group.truncatedCalls} /> : null}
          </span>
        );
        const canOpen = Boolean(onOpenAgent && group.scope === "main" && group.agentId);
        return (
          <div key={`${group.scope}:${group.agentId ?? ""}:${group.agentName}:${group.model ?? ""}`} className="space-y-2 px-5 py-3">
            <div className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm tabular-nums sm:grid-cols-[minmax(0,1fr)_4rem_5rem_4.5rem_4.5rem]">
              {canOpen ? (
                <button
                  type="button"
                  onClick={() => onOpenAgent?.(group)}
                  className="min-w-0 rounded-md text-left hover:underline focus-ring"
                  aria-label={t("usage.openAgent", { name: group.agentName })}
                >
                  {name}
                </button>
              ) : (
                name
              )}
              <span className="text-right text-muted-foreground sm:text-foreground">
                <span className="sm:hidden">{t("usage.callsShort", { n: group.calls })}</span>
                <span className="hidden sm:inline">{group.calls}</span>
                <span className="sm:hidden">{formatCompactTokens(tokens)}</span>
              </span>
              <span className="hidden text-right font-medium text-foreground sm:block">{formatCompactTokens(tokens)}</span>
              <span className="hidden text-right text-muted-foreground sm:block">
                {formatPercent(ratio(group.cachedInputTokens, group.inputTokens))}
              </span>
              <span className="hidden text-right text-muted-foreground sm:block">{formatModelTime(group.modelMs)}</span>
            </div>
            <ShareBar fraction={tokens / largest} />
          </div>
        );
      })}
    </SoftPanel>
  );
}

/** A list row's total tokens, right-aligned at the end of the row. */
export function TokensCell({ tokens }: { tokens: number }) {
  return (
    <span className="w-16 shrink-0 text-right text-sm font-semibold tabular-nums text-foreground">
      {formatCompactTokens(tokens)}
    </span>
  );
}

/** A quiet mark that some of a row's calls ended at the model's output limit. */
export function TruncatedMark({ count }: { count: number }) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const label = t("usage.truncatedMark", { count, formatted: format.number(count) });
  return (
    <span className="inline-flex shrink-0 items-center text-warning" title={label}>
      <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
      <span className="sr-only">{label}</span>
    </span>
  );
}

/**
 * How many model calls ended at the output limit: answers that stop
 * mid-sentence. Calm on purpose, a muted line with one amber icon, and nothing
 * at all when no call was cut off.
 */
export function TruncationNote({
  truncatedCalls,
  modelCalls,
  scope,
}: {
  truncatedCalls: number;
  modelCalls: number;
  /** Where the calls were: this conversation, or the last 30 days. */
  scope: "conversation" | "last30";
}) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  if (truncatedCalls <= 0) return null;
  const rate = truncationRate({ truncatedCalls, modelCalls });
  const sentence = t(`usage.truncation.${scope}`, {
    count: truncatedCalls,
    formatted: format.number(truncatedCalls),
  });
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground">
      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
      <span>
        {rate !== null
          ? t("usage.truncation.withRate", {
              sentence,
              rate: t("usage.truncation.rate", { rate: formatPercent(rate) }),
            })
          : t("usage.truncation.plain", { sentence })}
      </span>
    </p>
  );
}

/**
 * The tools an agent called (plan 41): how often, how often they failed, how
 * long a call takes and how much it returns. Laid out like the agent table so
 * the two read together; on a phone the figures wrap under the name.
 */
export function ToolTable({ tools }: { tools: UsageToolBreakdown[] }) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  const largest = Math.max(1, ...tools.map((tool) => tool.calls));
  const columns = "sm:grid-cols-[minmax(0,1fr)_4rem_4.5rem_4.5rem_5.5rem]";
  return (
    <SoftPanel className="divide-y divide-border/40 overflow-hidden">
      <div className={cn("hidden gap-3 px-5 py-2.5 sm:grid", columns)}>
        {(["tool", "calls", "errors", "avgTime", "avgOutput"] as const).map((heading, index) => (
          <span key={heading} className={cn(EYEBROW, index > 0 && "text-right")}>
            {t(`usage.table.${heading}`)}
          </span>
        ))}
      </div>
      {tools.map((tool) => {
        const duration = toolAvgDuration(tool);
        const output = toolAvgOutput(tool);
        const errors = formatPercent(toolErrorRate(tool));
        return (
          <div key={tool.toolName} className="space-y-2 px-5 py-3">
            <div
              className={cn(
                "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 text-sm tabular-nums",
                columns,
              )}
            >
              <span className="truncate font-mono text-sm text-foreground">{tool.toolName}</span>
              <span className="text-right text-muted-foreground sm:text-foreground">
                <span className="sm:hidden">
                  {t("usage.toolRowShort", { calls: format.number(tool.calls), errors })}
                </span>
                <span className="hidden sm:inline">{format.number(tool.calls)}</span>
              </span>
              <span
                className={cn("hidden text-right sm:block", tool.errors > 0 ? "text-warning" : "text-muted-foreground")}
                title={t("usage.toolFailed", { errors: format.number(tool.errors), calls: format.number(tool.calls) })}
              >
                {errors}
              </span>
              <span className="hidden text-right text-muted-foreground sm:block">
                {duration === null ? "—" : formatSeconds(duration)}
              </span>
              <span className="hidden text-right text-muted-foreground sm:block">
                {output === null ? "—" : t("usage.chars", { n: formatCompactTokens(output) })}
              </span>
            </div>
            <ShareBar fraction={tool.calls / largest} />
          </div>
        );
      })}
    </SoftPanel>
  );
}

/** A page's Tools section: the table, or a plain word on why it is empty. */
export function ToolsSection({ tools, detail }: { tools: UsageToolBreakdown[]; detail: string }) {
  const { t } = useTranslation("settings");
  return (
    <section className="space-y-4">
      <SectionTitle title={t("usage.tools")} detail={detail} />
      {tools.length === 0 ? (
        <UsageEmpty icon={Wrench} title={t("usage.noTools")}>
          {t("usage.noToolsBody")}
        </UsageEmpty>
      ) : (
        <ToolTable tools={tools} />
      )}
    </section>
  );
}

/** Coverage, said plainly: the split, calls and time exist only for newer answers. */
export function CoverageNote({ detailed, total }: { detailed: number; total: number }) {
  const { t } = useTranslation("settings");
  const format = useFormatters();
  if (total === 0 || detailed >= total) return null;
  return (
    <p className="flex items-start gap-2 text-xs text-muted-foreground">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>
        {t("usage.coverage", { detailed: format.number(detailed), total: format.number(total) })}
      </span>
    </p>
  );
}

export function UsageEmpty({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <SoftPanel className="flex flex-col items-center gap-2 px-6 py-10 text-center">
      <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <Icon size={18} aria-hidden />
      </span>
      <p className="text-sm font-semibold text-foreground">{title}</p>
      <p className="max-w-sm text-sm text-muted-foreground">{children}</p>
    </SoftPanel>
  );
}

export function UsageError({ message, onRetry }: { message: string; onRetry: () => void }) {
  const { t } = useTranslation("settings");
  return (
    <SoftPanel className="flex items-center justify-between gap-4 px-5 py-4">
      <div className="flex min-w-0 items-center gap-3" role="alert">
        <AlertCircle size={16} className="shrink-0 text-destructive" aria-hidden />
        <p className="text-sm text-muted-foreground">{message}</p>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 rounded-full bg-background/70 px-3 py-1.5 text-xs font-semibold text-foreground transition-colors hover:bg-background focus-ring"
      >
        {t("usage.retry")}
      </button>
    </SoftPanel>
  );
}

export function RowsSkeleton({ rows = 5 }: { rows?: number }) {
  return (
    <div className="space-y-2" aria-hidden>
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-[3.75rem] rounded-[1.1rem]" />
      ))}
    </div>
  );
}

export function SectionTitle({ title, detail, action }: { title: string; detail?: string; action?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0 space-y-0.5">
        <h3 className="text-base font-semibold text-foreground">{title}</h3>
        {detail ? <p className="text-sm text-muted-foreground">{detail}</p> : null}
      </div>
      {action}
    </div>
  );
}
