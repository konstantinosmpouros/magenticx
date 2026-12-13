import * as React from "react";

import { cn } from "@/shared/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Group, PanelSection, Row } from "@/shared/ui/panel";
import type {
  WorkflowBuilderIssue,
  WorkflowCasesChange,
  WorkflowFormField,
  WorkflowNodeDef,
  WorkflowNodeKindInfo,
  WorkflowSpec,
} from "@/shared/lib/types";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import { enumLabel, isCustomised, splitInspectorFields } from "@/features/workflows/lib/builder/inspectorLayout";
import { SCHEDULE_TRIGGER_KIND } from "@/features/workflows/lib/builder/schedule";
import { LLM_KIND } from "@/features/workflows/lib/builder/graph";
import { templatePaths } from "@/features/workflows/lib/builder/templates";
import { issueIsOn, kindFields } from "@/features/workflows/lib/builder/validate";
import { fieldsOfStep } from "@/features/workflows/lib/builder/wizardSteps";
import { Disclosure, FieldIssues } from "./FieldShell";
import { LlmModelPicker } from "./LlmModelPicker";
import { ScheduleTriggerEditor } from "./ScheduleTriggerEditor";
import { SchemaForm } from "./SchemaForm";

/** Config keys shown under Output (the rest of Output & input's are its Input). */
const OUTPUT_KEYS: ReadonlySet<string> = new Set(["output", "json_schema", "max_output_tokens"]);

/** A short enum as a compact choice in its row: an HTTP step's method. */
function HeaderChoice({
  nodeId,
  field,
  value,
  onChange,
  invalid,
}: {
  nodeId: string;
  field: WorkflowFormField;
  value: string;
  onChange: (value: string) => void;
  invalid: boolean;
}) {
  return (
    <Select value={value || undefined} onValueChange={onChange}>
      <SelectTrigger
        id={fieldDomId(nodeId, `config.${field.key}`)}
        aria-label={field.label}
        aria-invalid={invalid || undefined}
        className={cn(
          "h-7 w-auto min-w-0 max-w-[11rem] gap-1 rounded-md border-transparent bg-muted/60 px-2 py-0 font-mono text-[12px] font-medium text-muted-foreground shadow-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-primary/50 focus-visible:ring-offset-0 aria-[invalid=true]:text-destructive [&>svg]:h-3 [&>svg]:w-3",
        )}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="rounded-xl border border-border/60 bg-popover text-popover-foreground shadow-lg">
        {(field.options ?? []).map((option) => (
          <SelectItem key={option} value={option} className="rounded-lg font-mono text-xs">
            {enumLabel(option)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * One step's settings, one wizard step at a time (plan 50 §3.3), laid out on
 * the panel pattern's sections, groups and rows. `setup` is what the step
 * does: the kind's own fields from its JSON Schema (`SchemaForm`), the model
 * or method as the first row, rarely used ones under "More options", and the
 * issues of the step as a whole. `runs` is how long it may take; `data` is
 * what it answers with and what it is handed (and the name later steps read
 * it by); `schedule` is a schedule trigger's own editor. Which field goes
 * where is `lib/builder/wizardSteps`. The step's name is the wizard's header.
 */
export function NodeInspector({
  node,
  info,
  spec,
  issues,
  section,
  onConfig,
}: {
  node: WorkflowNodeDef;
  info: WorkflowNodeKindInfo | null;
  spec: WorkflowSpec;
  /** This node's issues. */
  issues: readonly WorkflowBuilderIssue[];
  section: "setup" | "runs" | "data" | "schedule";
  onConfig: (config: Record<string, unknown>, cases?: WorkflowCasesChange) => void;
}) {
  const fields = React.useMemo(() => (info ? kindFields(info) : []), [info]);
  const paths = React.useMemo(() => templatePaths(spec, node.id), [spec, node.id]);
  const isSchedule = node.kind === SCHEDULE_TRIGGER_KIND;
  const own = React.useMemo(
    () => (isSchedule || section === "schedule" ? [] : fieldsOfStep(node.kind, section, fields)),
    [isSchedule, section, node.kind, fields],
  );
  const layout = React.useMemo(() => splitInspectorFields(node.kind, own, node.config), [node.kind, own, node.config]);
  // Runs and Output & input have no "More options": every field of the step shows.
  const all = React.useMemo(() => [...layout.main, ...layout.more], [layout]);

  const form = (list: readonly WorkflowFormField[], lead?: React.ReactNode) =>
    list.length || lead ? (
      <SchemaForm
        nodeId={node.id}
        fields={list}
        config={node.config}
        onChange={onConfig}
        issues={issues}
        paths={paths}
        barePaths={paths}
        spec={spec}
        rows
        lead={lead}
      />
    ) : null;

  if (section === "schedule") {
    return (
      <PanelSection label="Schedule">
        <Group>
          <Row>
            <ScheduleTriggerEditor
              nodeId={node.id}
              config={node.config}
              issues={issues}
              onChange={(config) => onConfig(config)}
            />
          </Row>
        </Group>
      </PanelSection>
    );
  }

  if (section === "runs") {
    return (
      <PanelSection label="When it runs" description="How long this step may take before the run stops it.">
        {form(all) ?? (
          <p className="text-xs leading-5 text-muted-foreground">This step has no time limit to set.</p>
        )}
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          Retrying a failed step, what to do after an error and turning a step off come in a later update.
        </p>
      </PanelSection>
    );
  }

  if (section === "data") {
    const output = all.filter((field) => OUTPUT_KEYS.has(field.key));
    const input = all.filter((field) => !OUTPUT_KEYS.has(field.key));
    const reference = (
      <Row
        title="Later steps read it as"
        description="This name follows the step's name."
        control={
          <code className="break-all rounded bg-muted/70 px-1.5 py-0.5 font-mono text-[12px] text-foreground/85">
            nodes.{node.id}
          </code>
        }
      />
    );
    return (
      <>
        <PanelSection label="Output">{form(output, reference)}</PanelSection>
        <PanelSection label="Input">
          {form(input) ?? (
            <p className="text-xs leading-5 text-muted-foreground">
              It reads earlier steps through the values in its setup (the {"{ }"} helper in a field).
            </p>
          )}
        </PanelSection>
      </>
    );
  }

  // ---- setup ----
  const general = issues
    .filter((issue) => !issueIsOn(issue, "config") || issue.field === "config")
    .filter((issue) => issue.field !== "label");
  const headerField = layout.header;
  const headerIssues = headerField ? issues.filter((issue) => issueIsOn(issue, `config.${headerField.key}`)) : [];
  const headerValue = headerField
    ? typeof node.config[headerField.key] === "string"
      ? (node.config[headerField.key] as string)
      : typeof headerField.default === "string"
        ? headerField.default
        : (headerField.options?.[0] ?? "")
    : "";
  const setHeader = (next: string) => {
    if (headerField) onConfig({ ...node.config, [headerField.key]: next });
  };
  const headerInvalid = headerIssues.some((issue) => issue.severity === "error");
  const lead = headerField ? (
    <div className="px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <p className="text-[13.5px] font-medium text-foreground">{headerField.label}</p>
        <span className="flex min-w-0 flex-wrap items-center justify-end gap-1.5">
          {node.kind === LLM_KIND && headerField.key === "model" ? (
            <LlmModelPicker
              nodeId={node.id}
              field={headerField}
              value={headerValue}
              onChange={setHeader}
              invalid={headerInvalid}
            />
          ) : (
            <HeaderChoice
              nodeId={node.id}
              field={headerField}
              value={headerValue}
              onChange={setHeader}
              invalid={headerInvalid}
            />
          )}
        </span>
      </div>
      <FieldIssues issues={headerIssues} />
    </div>
  ) : undefined;
  const moreIssues = issues.filter(
    (issue) => issue.severity === "error" && layout.more.some((field) => issueIsOn(issue, `config.${field.key}`)),
  );
  const moreSet = layout.more.filter((field) => isCustomised(field, node.config)).length;

  return (
    <PanelSection label="Setup" description={info?.description}>
      <div className="space-y-4">
        {general.length ? (
          <div
            className="rounded-xl border border-destructive/25 bg-destructive/[0.05] px-3 py-2.5"
            id={fieldDomId(node.id, "edges")}
            tabIndex={-1}
          >
            <FieldIssues issues={general} />
          </div>
        ) : null}
        {info ? (
          (form(layout.main, lead) ?? (
            <p className="text-xs leading-5 text-muted-foreground">This step has nothing to set up.</p>
          ))
        ) : (
          <p className="text-xs text-muted-foreground">
            This kind isn&apos;t in the catalogue; its settings can&apos;t be edited here.
          </p>
        )}
        {info && layout.more.length ? (
          <Disclosure
            id={fieldDomId(node.id, "advanced")}
            title="More options"
            defaultOpen={moreIssues.length > 0}
            issueCount={moreIssues.length}
            setCount={moreSet}
          >
            {form(layout.more)}
          </Disclosure>
        ) : null}
      </div>
    </PanelSection>
  );
}
