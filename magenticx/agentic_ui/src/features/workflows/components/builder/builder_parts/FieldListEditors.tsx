import * as React from "react";
import { Plus, Trash2 } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import type {
  WorkflowBuilderIssue,
  WorkflowInputDef,
  WorkflowValueType,
} from "@/shared/lib/types";
import { ICON_BUTTON, INPUT_SM, SMALL_BUTTON, VALUE_TYPES } from "@/features/workflows/lib/builder/consts";
import { fieldDomId } from "@/features/workflows/lib/builder/ids";
import { issueIsOn } from "@/features/workflows/lib/builder/validate";
import { formatTyped, parseTyped } from "@/features/workflows/lib/builder/values";
import { ChoiceSelect } from "./Controls";
import { EmptyNote, FieldIssues, Toggle } from "./FieldShell";
import { useTranslation } from "react-i18next";

const TYPE_OPTIONS = VALUE_TYPES.map((type) => ({ value: type, label: type }));

/** A default typed as text and written when it fits the type (empty = none). */
function DefaultField({
  id,
  type,
  value,
  onChange,
  label,
}: {
  id: string;
  type: WorkflowValueType;
  value: unknown;
  onChange: (value: unknown) => void;
  label: string;
}) {
  const { t } = useTranslation("workflows");
  const [text, setText] = React.useState(() => formatTyped(type, value));
  const [error, setError] = React.useState<string | null>(null);
  const written = React.useRef(value);
  React.useEffect(() => {
    if (value !== written.current) {
      written.current = value;
      setText(formatTyped(type, value));
      setError(null);
    }
  }, [value, type]);
  return (
    <div className="min-w-0 flex-1">
      <input
        id={id}
        value={text}
        onChange={(event) => {
          const next = event.target.value;
          setText(next);
          const parsed = parseTyped(type, next);
          if (parsed.ok) {
            setError(null);
            written.current = parsed.value;
            onChange(parsed.value);
          } else {
            setError(parsed.message);
          }
        }}
        placeholder={type === "string" ? t("inputsEditor.defaultOptional") : t("inputsEditor.defaultJson", { type })}
        aria-label={label}
        aria-invalid={Boolean(error) || undefined}
        spellCheck={false}
        className={cn(INPUT_SM, "font-mono")}
      />
      {error ? <p className="mt-1 text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

function NameField({
  id,
  value,
  onChange,
  label,
  invalid,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  label: string;
  invalid: boolean;
}) {
  const { t } = useTranslation("workflows");
  return (
    <input
      id={id}
      value={value}
      onChange={(event) => onChange(event.target.value.replace(/\s+/g, "_"))}
      maxLength={64}
      placeholder={t("schema.namePlaceholder")}
      aria-label={label}
      aria-invalid={invalid || undefined}
      spellCheck={false}
      className={cn(INPUT_SM, "font-mono")}
    />
  );
}

/**
 * The run's inputs: what whoever starts a run supplies (the Run dialog's
 * form), read as `{{input.<name>}}`. Name, type, required, default, and a
 * description the Run dialog shows.
 */
export function InputsEditor({
  inputs,
  onChange,
  issues,
  max = 32,
}: {
  inputs: WorkflowInputDef[];
  onChange: (inputs: WorkflowInputDef[]) => void;
  issues: readonly WorkflowBuilderIssue[];
  max?: number;
}) {
  const { t } = useTranslation("workflows");
  const update = (index: number, patch: Partial<WorkflowInputDef>) =>
    onChange(inputs.map((input, at) => (at === index ? { ...input, ...patch } : input)));
  return (
    <div className="space-y-2.5">
      {inputs.length ? (
        inputs.map((input, index) => {
          const at = `inputs[${index}]`;
          const own = issues.filter((issue) => issueIsOn(issue, at));
          return (
            <div key={`input-${index}`} className="rounded-xl border border-border/60 bg-muted/20 p-2.5" role="group" aria-label={t("inputsEditor.input", { n: index + 1 })}>
              <div className="flex items-center gap-1.5">
                <div className="min-w-0 flex-1">
                  <NameField
                    id={fieldDomId(null, `${at}.name`)}
                    value={input.name}
                    onChange={(name) => update(index, { name })}
                    label={t("inputsEditor.name", { n: index + 1 })}
                    invalid={own.some((issue) => issue.field === `${at}.name`)}
                  />
                </div>
                <div className="w-[6.5rem] flex-shrink-0">
                  <ChoiceSelect
                    id={fieldDomId(null, `${at}.type`)}
                    value={input.type}
                    options={TYPE_OPTIONS}
                    onChange={(type) => update(index, { type: type as WorkflowValueType, default: null })}
                    small
                    ariaLabel={t("inputsEditor.type", { n: index + 1 })}
                  />
                </div>
                <button
                  type="button"
                  className={cn(ICON_BUTTON, "hover:text-destructive")}
                  onClick={() => onChange(inputs.filter((_, other) => other !== index))}
                  aria-label={t("inputsEditor.removeN", { n: index + 1 })}
                  title={t("inputsEditor.remove")}
                >
                  <Trash2 className="h-3.5 w-3.5" aria-hidden />
                </button>
              </div>
              <div className="mt-1.5 flex items-center gap-2">
                <DefaultField
                  id={fieldDomId(null, `${at}.default`)}
                  type={input.type}
                  value={input.default ?? null}
                  onChange={(value) => update(index, { default: value })}
                  label={t("inputsEditor.default", { n: index + 1 })}
                />
                <label className="flex flex-shrink-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <Toggle checked={Boolean(input.required)} onChange={(required) => update(index, { required })} label={t("inputsEditor.required", { n: index + 1 })} />
                  {t("schema.required")}
                </label>
              </div>
              <input
                value={input.description ?? ""}
                onChange={(event) => update(index, { description: event.target.value })}
                maxLength={500}
                placeholder={t("inputsEditor.descriptionPlaceholder")}
                aria-label={t("inputsEditor.description", { n: index + 1 })}
                className={cn(INPUT_SM, "mt-1.5")}
              />
              <FieldIssues issues={own} />
            </div>
          );
        })
      ) : (
        <EmptyNote>{t("inputsEditor.empty")}</EmptyNote>
      )}
      <button
        type="button"
        className={SMALL_BUTTON}
        disabled={inputs.length >= max}
        onClick={() => onChange([...inputs, { name: "", type: "string", required: false, default: null, description: "" }])}
      >
        <Plus className="h-3.5 w-3.5" aria-hidden />
        {t("inputsEditor.add")}
      </button>
    </div>
  );
}
