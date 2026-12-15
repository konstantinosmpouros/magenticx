import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";
import { CircleAlert, Clock, GitBranch, Timer } from "lucide-react";

import type {
  WorkflowApprovalDecision,
  WorkflowDetailTab,
  WorkflowExecution,
} from "@/shared/lib/types";
import { DETAIL_TABS, VIEW_MOTION } from "@/features/workflows/lib/consts";
import { executionStateWrites, formatClock, formatDuration } from "@/features/workflows/lib/format";
import type { WorkflowsKey } from "@/features/workflows/lib/i18n";
import { EXECUTION_STATUS_META } from "@/features/workflows/lib/status";
import { AgentActivity } from "./AgentActivity";
import { ApprovalCard } from "./ApprovalCard";
import { KindTile } from "../workflow_parts/KindTile";
import { StatusChip } from "./StatusChip";
import { ToolCallList } from "./ToolCallList";
import { StepInput, StepOutput } from "./StepOutput";
import { ValueTree } from "./ValueTree";
import { Segmented } from "@/shared/ui/segmented";
import { PanelSection } from "@/shared/ui/panel";
import { useTranslation } from "react-i18next";

type ExecutionDetailsProps = {
  execution: WorkflowExecution;
  label: string;
  /** The step's kind (its tile); empty when the node is no longer in the spec. */
  kind?: string;
  kindLabel: string;
  /** How many times this step ran in the run; "Run N" shows only above 1. */
  passes?: number;
  onResume: (decision: WorkflowApprovalDecision, comment?: string) => Promise<void>;
  /** Hide the title row (the step detail's panel header shows its own). */
  hideTitle?: boolean;
  /** Sections between the error / approval and the Data (the step detail's Test). */
  extra?: React.ReactNode;
};

/** Why the Saved tab is empty, by status ("workflows" keys). */
const STATE_EMPTY: Partial<Record<WorkflowExecution["status"], WorkflowsKey>> = {
  running: "details.stateEmpty.running",
  waiting: "details.stateEmpty.waiting",
  failed: "details.stateEmpty.failed",
  cancelled: "details.stateEmpty.cancelled",
};

function StateTab({ execution }: { execution: WorkflowExecution }) {
  const { t } = useTranslation("workflows");
  const writes = React.useMemo(() => executionStateWrites(execution), [execution]);
  if (!writes.length) {
    return (
      <p className="rounded-xl bg-muted/30 px-3 py-2.5 text-xs italic text-muted-foreground">
        {t(STATE_EMPTY[execution.status] ?? "details.stateEmpty.none")}
      </p>
    );
  }
  return (
    <ul className="space-y-2" aria-label={t("details.savedToState")}>
      {writes.map((write, index) => (
        <li
          key={`${write.kind}-${write.path}-${index}`}
          className="rounded-xl border border-border/60 bg-card/40 px-3.5 py-2.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="flex-shrink-0 rounded-full bg-primary/[0.1] px-2 py-0.5 text-[11px] font-semibold uppercase tracking-[0.08em] text-primary">
              {write.action}
            </span>
            <code className="min-w-0 truncate font-mono text-xs text-foreground" title={write.path}>
              {write.path}
            </code>
          </div>
          {write.note ? (
            <p className="mt-1 text-xs leading-5 text-muted-foreground">{write.note}</p>
          ) : null}
          {write.hasValue ? (
            <div className="-mx-1.5 mt-1.5 min-w-0">
              <ValueTree value={write.value} label={write.path} />
            </div>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

/**
 * One execution's details, on the panel pattern's sections: its header (step, Run N when it ran more than once,
 * status, timing, branch), its
 * error, the approval it waits on, an agent step's agent and its tool calls
 * (plan 50 R9), and its **Data** behind a segmented switch
 * (plan 50 R8) — Output (a summary of what it did per kind, then the rest as a
 * folding tree or raw JSON — `StepOutput`), Input (the resolved config it
 * ran with), Saved (what it saved: its result, an llm turn, variables), Tool
 * calls (the chat's tool views, when it made any). The chosen view is kept
 * when another execution is selected, so stepping through a loop compares
 * like with like.
 */
export function ExecutionDetails({
  execution,
  label,
  kind = "",
  kindLabel,
  passes = 1,
  onResume,
  hideTitle = false,
  extra = null,
}: ExecutionDetailsProps) {
  const { t } = useTranslation("workflows");
  const [tab, setTab] = React.useState<WorkflowDetailTab>("output");
  const reduceMotion = useReducedMotion();
  const meta = EXECUTION_STATUS_META[execution.status];
  const duration = formatDuration(execution.durationMs);
  const calls = execution.toolCalls.length;
  const options = DETAIL_TABS.filter((entry) => entry.id !== "tools" || calls > 0).map((entry) => ({
    id: entry.id,
    label: entry.id === "tools" ? `${t(entry.label)} (${calls})` : t(entry.label),
  }));
  // A view this execution does not have (no tool calls) shows its Output.
  const shown: WorkflowDetailTab = options.some((entry) => entry.id === tab) ? tab : "output";
  const shownLabel = options.find((entry) => entry.id === shown)?.label ?? t("view.tabs.output");

  return (
    <section aria-label={t("details.label", { step: label })} className="min-w-0 space-y-6">
      {!hideTitle ? (
        <header className="flex min-w-0 items-start gap-3">
          <KindTile kind={kind} size="md" className="mt-0.5" />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 className="min-w-0 truncate text-[15px] font-semibold tracking-tight text-foreground">
                {label}
              </h3>
              {passes > 1 ? (
                <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
                  {t("templates.run", { index: execution.iteration })}
                </span>
              ) : null}
              <StatusChip meta={meta} />
              {(execution.attempt ?? 1) > 1 ? (
                <span
                  className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground"
                  data-testid="execution-attempt"
                >
                  {t("details.attempt", { attempt: execution.attempt })}
                </span>
              ) : null}
            </div>
            <p className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs tabular-nums text-muted-foreground">
              {kindLabel ? <span className="font-medium text-foreground/70">{kindLabel}</span> : null}
              {kindLabel ? <span aria-hidden className="text-muted-foreground/40">·</span> : null}
              <span className="inline-flex items-center gap-1">
                <Clock className="h-3 w-3" aria-hidden />
                {formatClock(execution.startedAt)}
              </span>
              {duration ? (
                <>
                  <span aria-hidden className="text-muted-foreground/40">·</span>
                  <span className="inline-flex items-center gap-1">
                    <Timer className="h-3 w-3" aria-hidden />
                    {duration}
                  </span>
                </>
              ) : null}
              {execution.branch ? (
                <span className="ml-1 inline-flex items-center gap-1 rounded-full bg-primary/[0.08] px-2 py-0.5 font-medium text-primary">
                  <GitBranch className="h-3 w-3" aria-hidden />
                  {execution.branch}
                </span>
              ) : null}
            </p>
          </div>
        </header>
      ) : null}

      {execution.error ? (
        <div
          role="alert"
          className="flex gap-2.5 rounded-2xl border border-destructive/25 bg-destructive/[0.06] px-3.5 py-3"
        >
          <CircleAlert className="mt-0.5 h-4 w-4 flex-shrink-0 text-destructive" aria-hidden />
          <div className="min-w-0">
            <p className="text-[13px] font-semibold text-destructive">
              {execution.error.code ? (
                <code className="mr-1.5 font-mono text-xs">{execution.error.code}</code>
              ) : null}
              {t("status.failed")}
            </p>
            <p className="whitespace-pre-wrap break-words text-[13px] leading-5 text-foreground [overflow-wrap:anywhere]">
              {execution.error.message}
            </p>
          </div>
        </div>
      ) : null}

      {execution.status === "waiting" && execution.approval ? (
        <ApprovalCard
          key={execution.executionId}
          approval={execution.approval}
          onResolve={onResume}
        />
      ) : null}

      {kind === "agent" || execution.agent ? <AgentActivity execution={execution} /> : null}

      {extra}

      <PanelSection label={t("details.data")}>
        <Segmented
          ariaLabel={t("details.dataAria")}
          value={shown}
          onChange={setTab}
          options={options}
          size="sm"
        />

        <div
          role="group"
          aria-label={shownLabel}
          data-testid="execution-data-panel"
          tabIndex={0}
          className="mt-3 rounded-lg focus-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
        >
          <motion.div
            key={shown}
            initial={reduceMotion ? false : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: VIEW_MOTION.base, ease: VIEW_MOTION.ease }}
          >
          {shown === "input" ? <StepInput kind={kind} execution={execution} /> : null}
          {shown === "output" ? <StepOutput kind={kind} execution={execution} /> : null}
          {shown === "state" ? <StateTab execution={execution} /> : null}
          {shown === "tools" ? <ToolCallList calls={execution.toolCalls} /> : null}
          </motion.div>
        </div>
      </PanelSection>
    </section>
  );
}
