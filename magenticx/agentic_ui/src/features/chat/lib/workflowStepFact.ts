/**
 * What the chat's workflow card says and shows of a step under its name: the one
 * real thing it works with (the hour it starts, the connector, the model, the
 * site), else in a word what kind of step it is. Pure; the words come from the
 * `chat` catalogue.
 */
import { modelLabel } from "@/features/agents/lib/agentSpec";
import { i18n } from "@/shared/lib/i18n";
import { clock, describeSchedule } from "@/shared/lib/schedule";
import type { WorkflowBuildGraph, WorkflowStepUses } from "@/shared/lib/types";
import { kindCategory } from "@/shared/lib/workflowKinds";
import type { McpToolOriginOf } from "./mcpToolDirectory";

/** A connector's own picture, in place of the kind's icon. */
export type StepMark = { logo: string | null; site: string | null };
export type StepFact = { text: string; mark: StepMark | null };

/** A cron expression with one hour and one minute, whatever its days. */
const ONE_TIME = /^(\d{1,2})\s+(\d{1,2})(\s+\S+){3}$/;

/** When it starts, as short as it can be said: the hour alone when there is one, the step's name has the days. */
function startText({ cron, everySeconds, runAt }: WorkflowStepUses): string | null {
  const at = cron ? ONE_TIME.exec(cron.trim()) : null;
  if (at) return clock(Number(at[2]), Number(at[1]));
  if (cron) return describeSchedule({ scheduleKind: "cron", scheduleSpec: { cron_expr: cron } });
  if (everySeconds) return describeSchedule({ scheduleKind: "interval", scheduleSpec: { interval_seconds: everySeconds } });
  return runAt && !Number.isNaN(Date.parse(runAt))
    ? describeSchedule({ scheduleKind: "one_off", scheduleSpec: { run_at: runAt } })
    : null;
}

/** `originOf` knows the user's connectors; null where there are none to know (a share). */
export function stepFact(node: WorkflowBuildGraph["nodes"][number], originOf: McpToolOriginOf | null): StepFact {
  const { uses = {} } = node;
  const origin = uses.tool ? (originOf?.(uses.tool) ?? null) : null;
  const text =
    origin?.serverName ??
    startText(uses) ??
    (uses.model ? modelLabel(uses.model) : null) ??
    uses.host?.replace(/^www\./, "") ??
    i18n.t(`chat:workCard.kind.${kindCategory(node.kind)}`);
  return { text, mark: origin && (origin.logo || origin.site) ? { logo: origin.logo, site: origin.site } : null };
}
