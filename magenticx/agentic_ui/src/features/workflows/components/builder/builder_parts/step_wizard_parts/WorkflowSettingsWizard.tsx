import * as React from "react";

import { cn } from "@/shared/lib/utils";
import { INPUT } from "@/shared/lib/consts/panel";
import { Group, PanelHeader, PanelSection, Row, Wizard } from "@/shared/ui/panel";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import type {
  SettingsWizardStepId,
  WizardStep,
  WorkflowBuilderIssue,
  WorkflowDraftAction,
  WorkflowNotify,
  WorkflowNotifyMode,
  WorkflowSpec,
} from "@/shared/lib/types";
import { END_KIND, SET_KIND } from "@/features/workflows/lib/builder/graph";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import { SCHEDULE_TRIGGER_KIND } from "@/features/workflows/lib/builder/schedule";
import { issueIsOn } from "@/features/workflows/lib/builder/validate";
import { variableNames } from "@/features/workflows/lib/builder/variables";
import { SETTINGS_WIZARD_STEPS, settingsStepOfIssue } from "@/features/workflows/lib/builder/wizardSteps";
import { ChoiceSelect } from "../Controls";
import { FieldIssues } from "../FieldShell";
import { InputsEditor } from "../FieldListEditors";

/** "Notify me" (plan 50 R5, D6): stored on the workflow; delivery is plan 04's. */
const NOTIFY_OPTIONS: Array<{ value: WorkflowNotifyMode; label: string }> = [
  { value: "never", label: "Never" },
  { value: "needs_me", label: "When something needs me" },
  { value: "every_run", label: "Every run" },
];
const isNotifyMode = (value: string): value is WorkflowNotifyMode =>
  NOTIFY_OPTIONS.some((option) => option.value === value);

const keepOf = (config: Record<string, unknown>): string[] =>
  Array.isArray(config.keep) ? config.keep.filter((name): name is string => typeof name === "string") : [];

/** The Set steps that write `name`, by their names. */
const settersOf = (spec: WorkflowSpec, name: string) =>
  spec.nodes
    .filter((node) => node.kind === SET_KIND)
    .filter((node) => {
      const values = node.config.values;
      return Boolean(values && typeof values === "object" && !Array.isArray(values) && name in values);
    })
    .map((node) => node.label?.trim() || node.id);

/**
 * The workflow's settings as a wizard (plan 50 §3.3), the step editor's
 * twin: General (name, description, the issues of the workflow as a whole) →
 * Notifications → Inputs (asked for when a run starts) → Variables (which
 * ones the next run keeps: every End step's `keep`). Edits go straight to the
 * draft. "Notify me" is the workflow's own setting, saved at once on its own
 * (`notify`, plan 50 D6: stored only); before the workflow exists (a new one
 * is created by its first autosave) it is off and says so.
 */
export function WorkflowSettingsWizard({
  spec,
  dispatch,
  issues,
  compact,
  start,
  notify,
  onNotify,
  onClose,
}: {
  spec: WorkflowSpec;
  /** The workflow's "Notify me"; null before it exists on the server. */
  notify: WorkflowNotify | null;
  onNotify: (next: WorkflowNotify) => void;
  dispatch: (action: WorkflowDraftAction, options?: { coalesce?: string }) => void;
  /** Workflow-level issues (`nodeId` null). */
  issues: readonly WorkflowBuilderIssue[];
  compact: boolean;
  start: SettingsWizardStepId | null;
  onClose: () => void;
}) {
  const [initial] = React.useState(() =>
    Math.max(0, SETTINGS_WIZARD_STEPS.findIndex((step) => step.id === start)),
  );
  const flagged = new Set(issues.map((issue) => settingsStepOfIssue(issue.field)));
  const nameId = fieldDomId(null, "name");
  const descriptionId = fieldDomId(null, "description");
  const nameIssues = issues.filter((issue) => issue.field === "name");
  const general = issues.filter(
    (issue) => !["name", "description"].includes(issue.field) && !issueIsOn(issue, "inputs"),
  );
  const scheduled = spec.nodes.some((node) => node.kind === SCHEDULE_TRIGGER_KIND);
  const ends = spec.nodes.filter((node) => node.kind === END_KIND);
  const variables = variableNames(spec);
  const kept = (name: string) => ends.length > 0 && ends.every((node) => keepOf(node.config).includes(name));
  const toggleKeep = (name: string) => {
    const on = !kept(name);
    dispatch({
      type: "batch",
      actions: ends.map((node) => {
        const keep = keepOf(node.config).filter((entry) => entry !== name);
        const next = on ? [...keep, name] : keep;
        const config = { ...node.config };
        if (next.length) config.keep = next;
        else delete config.keep;
        return { type: "update-node" as const, id: node.id, patch: { config } };
      }),
    });
  };

  const content: Record<SettingsWizardStepId, React.ReactNode> = {
    general: (
      <PanelSection label="General">
        <div className="space-y-4">
          {general.length ? (
            <div
              className="rounded-xl border border-destructive/25 bg-destructive/[0.05] px-3 py-2.5"
              id={fieldDomId(null, "nodes")}
              tabIndex={-1}
            >
              <FieldIssues issues={general} />
            </div>
          ) : null}
          <Group>
            <Row title="Name" stack>
              <input
                id={nameId}
                aria-label="Name"
                value={spec.name}
                onChange={(event) => dispatch({ type: "set-name", value: event.target.value }, { coalesce: "name" })}
                maxLength={120}
                placeholder="Name this workflow"
                aria-invalid={nameIssues.some((issue) => issue.severity === "error") || undefined}
                className={INPUT}
              />
              <FieldIssues issues={nameIssues} />
            </Row>
            <Row title="Description" stack>
              <textarea
                id={descriptionId}
                aria-label="Description"
                value={spec.description ?? ""}
                onChange={(event) =>
                  dispatch({ type: "set-description", value: event.target.value }, { coalesce: "description" })
                }
                maxLength={2000}
                rows={2}
                placeholder="What it does, for whoever runs it"
                className={cn(INPUT, "block min-h-[3rem] resize-y leading-relaxed")}
              />
              <FieldIssues issues={issues.filter((issue) => issue.field === "description")} />
            </Row>
          </Group>
        </div>
      </PanelSection>
    ),
    notify: (
      <PanelSection label="Notifications">
        <Group>
          <Row title="Notify me" description="For runs that start on their own" stack>
            <ChoiceSelect
              value={notify?.mode ?? "never"}
              options={NOTIFY_OPTIONS}
              onChange={(value) => {
                if (notify && isNotifyMode(value)) onNotify({ ...notify, mode: value });
              }}
              ariaLabel="Notify me"
              disabled={!notify}
            />
          </Row>
          <Row
            title="Also by email"
            description="To your sign-in address"
            control={
              <ToggleSwitch
                checked={notify?.email ?? false}
                disabled={!notify || notify.mode === "never"}
                onToggle={() => notify && onNotify({ ...notify, email: !notify.email })}
                label="Also by email"
              />
            }
          />
        </Group>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          {notify
            ? "Saved with the workflow. Until notifications are sent, a run that needs you shows in the sidebar and on its run page."
            : "Available once the workflow is saved: make a first change and it saves itself."}
        </p>
      </PanelSection>
    ),
    inputs: (
      <PanelSection
        label="Inputs"
        description={`Asked for when a run starts; steps read them as {{input.name}}.${scheduled ? " A scheduled run uses each input's default." : ""}`}
      >
        <InputsEditor
          inputs={spec.inputs}
          onChange={(inputs) => dispatch({ type: "set-inputs", inputs }, { coalesce: "inputs" })}
          issues={issues}
        />
      </PanelSection>
    ),
    vars: (
      <PanelSection label="Variables" description="A Set step creates one. Kept ones carry over to the next run.">
        {variables.length && ends.length ? (
          <Group>
            {variables.map((name) => {
              const setters = settersOf(spec, name);
              return (
                <Row
                  key={name}
                  title={<span className="font-mono text-[13px]">{name}</span>}
                  description={setters.length ? `Set by ${setters.join(", ")}` : undefined}
                  control={
                    <ToggleSwitch
                      checked={kept(name)}
                      onToggle={() => toggleKeep(name)}
                      label={`Keep ${name} for the next run`}
                    />
                  }
                />
              );
            })}
          </Group>
        ) : (
          <p className="text-xs leading-5 text-muted-foreground">
            {variables.length
              ? "Add an End step to keep variables for the next run."
              : "None yet. A Set step creates one."}
          </p>
        )}
      </PanelSection>
    ),
  };

  const steps: WizardStep[] = SETTINGS_WIZARD_STEPS.map((step) => ({
    id: step.id,
    label: step.label,
    issue: flagged.has(step.id),
    content: content[step.id],
  }));

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="workflow-settings-wizard">
      <Wizard
        compact={compact}
        steps={steps}
        initial={initial}
        onDone={onClose}
        header={(stepper) => (
          <PanelHeader
            title="Workflow settings"
            subtitle="Edits apply as you type; Save keeps them."
            onClose={onClose}
            closeLabel="Close the settings"
          >
            {stepper}
          </PanelHeader>
        )}
      />
    </div>
  );
}
