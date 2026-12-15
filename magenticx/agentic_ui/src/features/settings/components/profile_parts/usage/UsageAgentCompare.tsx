import type { ReactNode } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn, formatCompactTokens, formatModelTime } from "@/shared/lib/utils";
import { mapIcon } from "@/shared/lib/consts";
import { formatNumber } from "@/shared/lib/i18n/format";
import type { UsageAgentEntity } from "@/shared/lib/types";
import {
  MIN_ANSWERS_FOR_RATIOS,
  cacheHitRate,
  callsPerAnswer,
  formatPercent,
  formatRatio,
  ratio,
  timePerAnswer,
  timePerCall,
  toolsPerAnswer,
  engineLabel,
} from "@/features/settings/lib/usageMetrics";
import { SoftPanel } from "@/shared/ui/surfaces";
import { AgentKindBadge } from "./UsageParts";

// Two or three agents side by side, one row per measure. Per-answer measures
// lead because totals only say who was used most; the ▲/▼ marks show the
// highest and lowest in each row — neutral marks, not a verdict, since "more
// tokens per answer" can be a deeper agent as easily as a wasteful one.

type Measure = {
  label: "answers" | "conversations" | "tokens" | "tokensPerAnswer" | "callsPerAnswer" | "toolsPerAnswer" | "timePerAnswer" | "timePerCall" | "cacheHit" | "cutOff";
  value: (agent: UsageAgentEntity) => number | null;
  format: (value: number) => string;
  perAnswer?: boolean;
};

const MEASURES: Measure[] = [
  { label: "answers", value: (a) => a.answers, format: (v) => formatNumber(v) },
  { label: "conversations", value: (a) => a.conversations, format: (v) => formatNumber(v) },
  { label: "tokens", value: (a) => a.totalTokens, format: formatCompactTokens },
  { label: "tokensPerAnswer", value: (a) => ratio(a.totalTokens, a.answers), format: formatCompactTokens, perAnswer: true },
  { label: "callsPerAnswer", value: callsPerAnswer, format: (v) => formatRatio(v), perAnswer: true },
  { label: "toolsPerAnswer", value: toolsPerAnswer, format: (v) => formatRatio(v), perAnswer: true },
  { label: "timePerAnswer", value: timePerAnswer, format: formatModelTime, perAnswer: true },
  { label: "timePerCall", value: timePerCall, format: formatModelTime, perAnswer: true },
  { label: "cacheHit", value: cacheHitRate, format: (v) => formatPercent(v), perAnswer: true },
  { label: "cutOff", value: (a) => a.truncatedCalls, format: (v) => formatNumber(v) },
];

function Cell({ children, mark }: { children: ReactNode; mark: "high" | "low" | null }) {
  const { t } = useTranslation("settings");
  return (
    <span className="flex items-center justify-end gap-1 tabular-nums">
      {children}
      {mark === "high" ? (
        <>
          <ArrowUp className="h-3 w-3 text-foreground" aria-hidden />
          <span className="sr-only">{t("usage.compare.highest")}</span>
        </>
      ) : mark === "low" ? (
        <>
          <ArrowDown className="h-3 w-3 text-muted-foreground" aria-hidden />
          <span className="sr-only">{t("usage.compare.lowest")}</span>
        </>
      ) : null}
    </span>
  );
}

export function UsageAgentCompare({
  agents,
  onOpenAgent,
}: {
  agents: UsageAgentEntity[];
  onOpenAgent: (agent: UsageAgentEntity) => void;
}) {
  const { t } = useTranslation("settings");
  const columns = `minmax(9rem,1.2fr) repeat(${agents.length}, minmax(7rem,1fr))`;

  const rows = MEASURES.map((measure) => {
    const values = agents.map((agent) =>
      measure.perAnswer && agent.detailedAnswers < MIN_ANSWERS_FOR_RATIOS ? null : measure.value(agent),
    );
    const known = values.filter((v): v is number => v !== null);
    const distinct = new Set(known).size > 1;
    const high = distinct ? Math.max(...known) : null;
    const low = distinct ? Math.min(...known) : null;
    return { measure, values, high, low };
  });

  return (
    <div className="space-y-4">
      <SoftPanel className="overflow-x-auto">
        <div className="min-w-[28rem]">
          <div className="grid items-end gap-3 border-b border-border/40 px-5 py-4" style={{ gridTemplateColumns: columns }}>
            <span />
            {agents.map((agent) => {
              const Icon = mapIcon(agent.icon);
              return (
                <button
                  key={agent.key}
                  type="button"
                  onClick={() => onOpenAgent(agent)}
                  className="flex min-w-0 flex-col items-end gap-1 rounded-lg text-right focus-ring"
                >
                  <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-background/70">
                    <Icon className="h-4 w-4" aria-hidden />
                  </span>
                  <span className="max-w-full truncate text-sm font-semibold text-foreground hover:underline">{agent.name}</span>
                  <span className="flex flex-wrap justify-end gap-1">
                    <AgentKindBadge kind={agent.kind} />
                  </span>
                  {engineLabel(agent.engine) ? (
                    <span className="text-[11px] text-muted-foreground">{engineLabel(agent.engine)}</span>
                  ) : null}
                </button>
              );
            })}
          </div>
          {rows.map(({ measure, values, high, low }) => (
            <div
              key={measure.label}
              className="grid items-center gap-3 border-b border-border/30 px-5 py-2.5 text-sm last:border-b-0"
              style={{ gridTemplateColumns: columns }}
            >
              <span className="text-muted-foreground">{t(`usage.compare.measures.${measure.label}`)}</span>
              {values.map((value, index) => (
                <Cell key={agents[index].key} mark={value === null ? null : value === high ? "high" : value === low ? "low" : null}>
                  <span className={cn(value === null ? "text-muted-foreground" : "text-foreground")}>
                    {value === null ? "—" : measure.format(value)}
                  </span>
                </Cell>
              ))}
            </div>
          ))}
          {(["subagents", "models"] as const).map((field) => (
            <div
              key={field}
              className="grid items-start gap-3 border-t border-border/30 px-5 py-2.5 text-sm"
              style={{ gridTemplateColumns: columns }}
            >
              <span className="text-muted-foreground">{t(`usage.compare.${field}`)}</span>
              {agents.map((agent) => (
                <span key={agent.key} className="text-right text-xs text-foreground [overflow-wrap:anywhere]">
                  {agent[field].length ? agent[field].join(", ") : "—"}
                </span>
              ))}
            </div>
          ))}
        </div>
      </SoftPanel>
      <p className="text-xs text-muted-foreground">
        {t("usage.compare.note", { n: MIN_ANSWERS_FOR_RATIOS })}
      </p>
    </div>
  );
}
