import * as React from "react";

import type { WorkflowBuilderIssue, WorkflowTriggerOn } from "@/shared/lib/types";
import { Group, PanelSection, Row } from "@/shared/ui/panel";
import { Segmented } from "@/shared/ui/segmented";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import {
  WORKFLOW_TRIGGER_ON_OPTIONS,
  readWorkflowTriggerConfig,
} from "@/features/workflows/lib/builder/workflowTrigger";
import { FieldLayoutContext } from "@/features/workflows/lib/builder/fieldLayout";
import { Field, FieldIssues, Toggle } from "./FieldShell";
import { WorkflowPickerField } from "./WorkflowPickerField";
import { useTranslation } from "react-i18next";

const on = (issues: readonly WorkflowBuilderIssue[], field: string) => issues.filter((issue) => issue.field === field);

/**
 * The Workflow step of an "After a workflow" start (`trigger.workflow`,
 * plan 50 R9), on the panel pattern: which of the user's workflows (never
 * this one), when its run starts this one — succeeds, fails or either — and
 * on / off. The config keeps the engine's names (`workflow_id`, `on`,
 * `enabled`). A loop (A after B after A), a source with five dependents
 * already, or a source that is gone come back from Publish as issues on the
 * workflow field and show here and in the issues pill.
 */
export function WorkflowTriggerEditor({
  nodeId,
  selfId,
  config,
  issues,
  onChange,
}: {
  nodeId: string;
  /** The workflow being edited (never its own source). */
  selfId: string | null;
  config: Record<string, unknown>;
  /** This node's issues. */
  issues: readonly WorkflowBuilderIssue[];
  onChange: (config: Record<string, unknown>) => void;
}) {
  const { t } = useTranslation("workflows");
  const read = React.useMemo(() => readWorkflowTriggerConfig(config), [config]);
  const set = (patch: Record<string, unknown>) => onChange({ ...config, ...patch });
  const pickerId = fieldDomId(nodeId, "config.workflow_id");
  const onId = fieldDomId(nodeId, "config.on");
  const enabledId = fieldDomId(nodeId, "config.enabled");
  const pickerIssues = on(issues, "config.workflow_id");
  const rest = issues.filter(
    (issue) => (issue.field === "config" || issue.field.startsWith("config.")) && issue.field !== "config.workflow_id",
  );

  return (
    <PanelSection label={t("afterTriggerEditor.title")} description={t("afterTriggerEditor.hint")}>
      <Group>
        <FieldLayoutContext.Provider value="row">
          <Field
            label={t("wizard.step.workflow")}
            htmlFor={pickerId}
            required
            hint={t("afterTriggerEditor.workflowHint")}
            issues={pickerIssues}
            issuesId={`${pickerId}-issues`}
          >
            <WorkflowPickerField
              id={pickerId}
              value={read.workflow_id}
              selfId={selfId}
              onChange={(workflowId) => set({ workflow_id: workflowId })}
              invalid={pickerIssues.some((issue) => issue.severity === "error")}
              describedBy={pickerIssues.length ? `${pickerId}-issues` : undefined}
            />
          </Field>
        </FieldLayoutContext.Provider>
        <Row
          title={t("afterTriggerEditor.when")}
          control={
            // Equal segments: wide enough for "Succeeds" whole.
            <div className="w-[15rem] max-w-[58vw]">
              <Segmented
                idPrefix={onId}
                ariaLabel={t("afterTriggerEditor.when")}
                size="sm"
                value={read.on}
                options={WORKFLOW_TRIGGER_ON_OPTIONS.map((option) => ({ ...option, label: t(option.label) }))}
                onChange={(next: WorkflowTriggerOn) => set({ on: next })}
              />
            </div>
          }
        />
        <Row
          title={t("scheduleEditor.enabled")}
          description={read.enabled ? t("afterTriggerEditor.on") : t("afterTriggerEditor.off")}
          control={
            <Toggle id={enabledId} checked={read.enabled} onChange={(enabled) => set({ enabled })} label={t("scheduleEditor.enabled")} />
          }
        />
      </Group>
      {rest.length ? (
        <div className="mt-2">
          <FieldIssues issues={rest} />
        </div>
      ) : null}
    </PanelSection>
  );
}
