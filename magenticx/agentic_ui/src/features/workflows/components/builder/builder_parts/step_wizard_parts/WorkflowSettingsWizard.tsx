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
  WorkflowSpec,
} from "@/shared/lib/types";
import { END_KIND, SET_KIND } from "@/features/workflows/lib/builder/graph";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import { SCHEDULE_TRIGGER_KIND } from "@/features/workflows/lib/builder/schedule";
import { issueIsOn } from "@/features/workflows/lib/builder/validate";
import { variableNames } from "@/features/workflows/lib/builder/variables";
import { SETTINGS_WIZARD_STEPS, settingsStepOfIssue } from "@/features/workflows/lib/builder/wizardSteps";
import { formatList } from "@/shared/lib/i18n/format";
import { FieldIssues } from "../FieldShell";
import { InputsEditor } from "../FieldListEditors";
import { useTranslation } from "react-i18next";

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
 * (`notify`: whether its runs are told on the phone); before the workflow exists (a new one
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
  const { t } = useTranslation("workflows");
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
      <PanelSection label={t("wizard.settings.general")}>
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
            <Row title={t("history.field.name")} stack>
              <input
                id={nameId}
                aria-label={t("history.field.name")}
                value={spec.name}
                onChange={(event) => dispatch({ type: "set-name", value: event.target.value }, { coalesce: "name" })}
                maxLength={120}
                placeholder={t("settings.namePlaceholder")}
                aria-invalid={nameIssues.some((issue) => issue.severity === "error") || undefined}
                className={INPUT}
              />
              <FieldIssues issues={nameIssues} />
            </Row>
            <Row title={t("history.field.description")} stack>
              <textarea
                id={descriptionId}
                aria-label={t("history.field.description")}
                value={spec.description ?? ""}
                onChange={(event) =>
                  dispatch({ type: "set-description", value: event.target.value }, { coalesce: "description" })
                }
                maxLength={2000}
                rows={2}
                placeholder={t("settings.descriptionPlaceholder")}
                className={cn(INPUT, "block min-h-[3rem] resize-y leading-relaxed")}
              />
              <FieldIssues issues={issues.filter((issue) => issue.field === "description")} />
            </Row>
          </Group>
        </div>
      </PanelSection>
    ),
    notify: (
      <PanelSection label={t("wizard.settings.notify")}>
        <Group>
          <Row
            title={t("settings.notifyMe")}
            description={t("settings.notifyMeHint")}
            control={
              <ToggleSwitch
                checked={(notify?.mode ?? "every_run") !== "never"}
                disabled={!notify}
                onToggle={() => notify && onNotify({ ...notify, mode: notify.mode === "never" ? "every_run" : "never" })}
                label={t("settings.notifyMe")}
              />
            }
          />
        </Group>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          {notify
            ? t("settings.notifySaved")
            : t("settings.notifyUnsaved")}
        </p>
      </PanelSection>
    ),
    inputs: (
      <PanelSection
        label={t("wizard.settings.inputs")}
        description={scheduled ? t("settings.inputsHintScheduled", { example: "{{input.name}}" }) : t("settings.inputsHint", { example: "{{input.name}}" })}
      >
        <InputsEditor
          inputs={spec.inputs}
          onChange={(inputs) => dispatch({ type: "set-inputs", inputs }, { coalesce: "inputs" })}
          issues={issues}
        />
      </PanelSection>
    ),
    vars: (
      <PanelSection label={t("wizard.settings.vars")} description={t("settings.varsHint")}>
        {variables.length && ends.length ? (
          <Group>
            {variables.map((name) => {
              const setters = settersOf(spec, name);
              return (
                <Row
                  key={name}
                  title={<span className="font-mono text-[13px]">{name}</span>}
                  description={setters.length ? t("settings.setBy", { names: formatList(setters, "unit") }) : undefined}
                  control={
                    <ToggleSwitch
                      checked={kept(name)}
                      onToggle={() => toggleKeep(name)}
                      label={t("settings.keepVar", { name })}
                    />
                  }
                />
              );
            })}
          </Group>
        ) : (
          <p className="text-xs leading-5 text-muted-foreground">
            {variables.length
              ? t("settings.varsNeedEnd")
              : t("settings.varsNone")}
          </p>
        )}
      </PanelSection>
    ),
  };

  const steps: WizardStep[] = SETTINGS_WIZARD_STEPS.map((step) => ({
    id: step.id,
    label: t(step.label),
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
            title={t("ws.settings")}
            subtitle={t("settings.subtitle")}
            onClose={onClose}
            closeLabel={t("settings.close")}
          >
            {stepper}
          </PanelHeader>
        )}
      />
    </div>
  );
}
