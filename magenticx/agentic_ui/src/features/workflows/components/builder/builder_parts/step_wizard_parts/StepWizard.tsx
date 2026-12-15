import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { PanelHeader, Wizard } from "@/shared/ui/panel";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";
import type {
  StepWizardStepId,
  StepWizardTest,
  WizardStep,
  WorkflowBuilderIssue,
  WorkflowCasesChange,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowSpec,
  WorkflowStepSettings,
} from "@/shared/lib/types";
import { humanizeKind } from "@/shared/lib/workflowKinds";
import { kindInfoOf } from "@/features/workflows/lib/builder/graph";
import { stepIndexOf, stepWizardSteps, stepsWithIssues } from "@/features/workflows/lib/builder/wizardSteps";
import { useStepSample } from "@/features/workflows/hooks/useStepSample";
import { FieldIssues } from "../FieldShell";
import { NodeInspector } from "../NodeInspector";
import { WorkflowTriggerEditor } from "../WorkflowTriggerEditor";
import { StepNameInput } from "./StepNameInput";
import { StepPinEditor } from "./StepPinEditor";
import { StepRunSettings } from "./StepRunSettings";
import { StepSamples } from "./StepSamples";
import { StepTestSection } from "./StepTestSection";
import { TriggerStarts } from "./TriggerStarts";
import { useTranslation } from "react-i18next";

/** The header's ‹ ›: small, with a 36px hit area on touch screens. */
const NAV_BUTTON =
  "flex h-7 w-7 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:size-9";

/** Moving to the previous / next step of the workflow without closing. */
export type StepWizardNav = { index: number; total: number; prev: () => void; next: () => void };

/**
 * The step editor (plan 50 §3.3): a wizard over one step, in the builder's
 * central panel (a bottom sheet on a phone). The header is the step's name,
 * edited in place, with ‹ › to the previous / next step of the workflow and
 * close; under it the stepper, a red dot on each step with an issue (the
 * same issues the header's issues pill lists). The steps follow the kind
 * (`lib/builder/wizardSteps`): Setup → When it runs → Test → Output & input;
 * a trigger Starts → Schedule (a schedule) or Workflow (after a workflow,
 * `WorkflowTriggerEditor`) → Test; an End step Setup → Test. Every step
 * stays mounted, so what was typed survives Back and Next.
 *
 * Test and Output & input (plan 50 R7) share the step's sample
 * (`useStepSample`): the run its Execute started, followed live, else its
 * last output among the workflow's runs. Output & input adds the pinned
 * output typed by hand (D7) for a kind that can be pinned. A trigger's and
 * an End step's Test holds the output and input too.
 */
export function StepWizard({
  node,
  info,
  spec,
  catalog,
  issues,
  compact,
  start,
  nav,
  onClose,
  onRename,
  onLabel,
  onConfig,
  onSettings,
  onKind,
  test,
}: {
  node: WorkflowNodeDef;
  info: WorkflowNodeKindInfo | null;
  spec: WorkflowSpec;
  catalog: readonly WorkflowNodeKindInfo[];
  /** This node's issues (as the issues pill shows them). */
  issues: readonly WorkflowBuilderIssue[];
  compact: boolean;
  /** The step to open at (an issue's), else the first. */
  start: StepWizardStepId | null;
  nav: StepWizardNav | null;
  onClose: () => void;
  onRename: (to: string) => void;
  onLabel: (label: string) => void;
  onConfig: (config: Record<string, unknown>, cases?: WorkflowCasesChange) => void;
  /** "When it runs": the step's whole run settings. */
  onSettings: (settings: WorkflowStepSettings) => void;
  /** A trigger's Starts: swap the trigger's kind. */
  onKind: (kind: string) => void;
  /** Execute, pins (plan 50 R7). */
  test: StepWizardTest;
}) {
  const { t } = useTranslation("workflows");
  const kindLabel = info?.label ?? kindInfoOf(catalog, node.kind)?.label ?? humanizeKind(node.kind);
  const taken = React.useMemo(
    () => new Set(spec.nodes.map((other) => other.id).filter((id) => id !== node.id)),
    [spec.nodes, node.id],
  );
  const flagged = stepsWithIssues(node.kind, issues);
  const labelIssues = issues.filter((issue) => issue.field === "label");
  // Opened at once and never moved by an edit (a kind swapped keeps the step it is on).
  const [initial] = React.useState(() => stepIndexOf(node.kind, start));
  const { sample, loading, running, runError } = useStepSample({
    workflowId: test.workflowId,
    nodeId: node.id,
    runId: test.execute.runId,
  });
  const busy = test.execute.starting || running;
  const hasDataStep = stepWizardSteps(node.kind).some((step) => step.id === "data");
  const samples = <StepSamples sample={sample} pin={test.pin} busy={busy} loading={loading} />;

  const section = (id: StepWizardStepId): React.ReactNode => {
    switch (id) {
      case "starts":
        return <TriggerStarts kind={node.kind} catalog={catalog} onKind={onKind} />;
      case "test":
        return (
          <StepTestSection test={test} sample={sample} loading={loading} running={running} runError={runError}>
            {hasDataStep ? null : samples}
          </StepTestSection>
        );
      case "data":
        return (
          <>
            {samples}
            {test.pinnable ? <StepPinEditor nodeId={node.id} test={test} /> : null}
            <NodeInspector node={node} info={info} spec={spec} issues={issues} section={id} onConfig={onConfig} />
          </>
        );
      case "runs":
        return <StepRunSettings node={node} info={info} issues={issues} onSettings={onSettings} />;
      case "workflow":
        return (
          <WorkflowTriggerEditor
            nodeId={node.id}
            selfId={test.workflowId}
            config={node.config}
            issues={issues}
            onChange={(config) => onConfig(config)}
          />
        );
      default:
        return <NodeInspector node={node} info={info} spec={spec} issues={issues} section={id} onConfig={onConfig} />;
    }
  };
  const steps: WizardStep[] = stepWizardSteps(node.kind).map((step) => ({
    id: step.id,
    label: step.label,
    issue: flagged.has(step.id),
    content: section(step.id),
  }));

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-testid="workflow-step-wizard"
      // The canvas deletes a picked step on Delete / Backspace: never from inside the editor.
      onKeyDown={(event) => {
        if (event.key === "Delete" || event.key === "Backspace") event.stopPropagation();
      }}
    >
      <Wizard
        compact={compact}
        steps={steps}
        initial={initial}
        onDone={onClose}
        header={(stepper) => (
          <PanelHeader
            title={
              <span className="flex min-w-0 items-center gap-1">
                <StepNameInput
                  nodeId={node.id}
                  kind={node.kind}
                  label={node.label ?? ""}
                  placeholder={kindLabel}
                  taken={taken}
                  invalid={labelIssues.some((issue) => issue.severity === "error")}
                  onLabel={onLabel}
                  onRename={onRename}
                />
                {nav && nav.total > 1 ? (
                  <span className="flex flex-shrink-0 items-center">
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button
                          type="button"
                          onClick={nav.prev}
                          className={NAV_BUTTON}
                          aria-label={t("stepWizard.prev")}
                        >
                          <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        {t("stepWizard.prevTip", { n: ((nav.index - 1 + nav.total) % nav.total) + 1, total: nav.total })}
                      </TooltipContent>
                    </Tooltip>
                    <Tooltip>
                      <TooltipTrigger asChild>
                        <button type="button" onClick={nav.next} className={NAV_BUTTON} aria-label={t("stepWizard.next")}>
                          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
                        </button>
                      </TooltipTrigger>
                      <TooltipContent>
                        {t("stepWizard.nextTip", { n: ((nav.index + 1) % nav.total) + 1, total: nav.total })}
                      </TooltipContent>
                    </Tooltip>
                  </span>
                ) : null}
              </span>
            }
            subtitle={kindLabel}
            onClose={onClose}
            closeLabel={t("stepWizard.close")}
          >
            {labelIssues.length ? <FieldIssues issues={labelIssues} /> : null}
            {stepper}
          </PanelHeader>
        )}
      />
    </div>
  );
}
