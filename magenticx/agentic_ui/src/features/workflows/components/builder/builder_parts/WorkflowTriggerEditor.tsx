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
    <PanelSection label="After a workflow" description="Its runs use each input's default.">
      <Group>
        <FieldLayoutContext.Provider value="row">
          <Field
            label="Workflow"
            htmlFor={pickerId}
            required
            hint="One of your workflows. Each of its live runs that ends the way you pick starts this one once."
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
          title="When it"
          control={
            // Equal segments: wide enough for "Succeeds" whole.
            <div className="w-[15rem] max-w-[58vw]">
              <Segmented
                idPrefix={onId}
                ariaLabel="When it"
                size="sm"
                value={read.on}
                options={[...WORKFLOW_TRIGGER_ON_OPTIONS]}
                onChange={(next: WorkflowTriggerOn) => set({ on: next })}
              />
            </div>
          }
        />
        <Row
          title="Enabled"
          description={read.enabled ? "On: it starts after each matching run." : "Off: kept, but it never starts this workflow."}
          control={
            <Toggle id={enabledId} checked={read.enabled} onChange={(enabled) => set({ enabled })} label="Enabled" />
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
