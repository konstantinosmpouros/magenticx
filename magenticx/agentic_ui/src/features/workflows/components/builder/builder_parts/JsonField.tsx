import * as React from "react";

import { cn } from "@/shared/lib/utils";
import { INPUT } from "@/features/workflows/lib/builder/consts";
import { useTranslation } from "react-i18next";

const pretty = (value: unknown): string => {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
};

/**
 * The fallback editor for a config value whose shape the form has no widget
 * for: JSON in a monospace area, written only when it parses (and is of
 * `jsonType` when the schema names one); otherwise the field says why and
 * the last good value stands. Empty removes the value — unless `required`
 * (a typed pin, plan 50 D7: `null` must be typed). `check` adds a rule of the
 * caller's (a size cap); `onValidity` hears whether the text now stands.
 */
export function JsonField({
  id,
  value,
  onChange,
  jsonType,
  invalid,
  describedBy,
  required = false,
  check,
  onValidity,
  rows = 4,
  placeholder,
  label,
}: {
  id?: string;
  value: unknown;
  onChange: (value: unknown) => void;
  jsonType?: string;
  invalid?: boolean;
  describedBy?: string;
  required?: boolean;
  check?: (value: unknown) => string | null;
  onValidity?: (valid: boolean) => void;
  rows?: number;
  placeholder?: string;
  label?: string;
}) {
  const { t } = useTranslation("workflows");
  const [text, setText] = React.useState(() => pretty(value));
  const [error, setError] = React.useState<string | null>(null);
  const written = React.useRef(value);
  React.useEffect(() => {
    if (value !== written.current) {
      written.current = value;
      setText(pretty(value));
      setError(null);
    }
  }, [value]);

  const fail = (message: string) => {
    setError(message);
    onValidity?.(false);
  };

  const change = (next: string) => {
    setText(next);
    if (!next.trim()) {
      if (required) {
        fail(t("jsonField.required"));
        return;
      }
      setError(null);
      onValidity?.(true);
      written.current = undefined;
      onChange(undefined);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(next);
    } catch {
      fail(t("jsonField.invalid"));
      return;
    }
    const fits =
      !jsonType ||
      (jsonType === "array" && Array.isArray(parsed)) ||
      (jsonType === "object" && Boolean(parsed) && typeof parsed === "object" && !Array.isArray(parsed)) ||
      (jsonType === "string" && typeof parsed === "string") ||
      ((jsonType === "number" || jsonType === "integer") && typeof parsed === "number") ||
      (jsonType === "boolean" && typeof parsed === "boolean");
    if (!fits) {
      fail(jsonType === "array" ? t("jsonField.mustBeList") : t("jsonField.mustBe", { type: jsonType }));
      return;
    }
    const refused = check?.(parsed) ?? null;
    if (refused) {
      fail(refused);
      return;
    }
    setError(null);
    onValidity?.(true);
    written.current = parsed;
    onChange(parsed);
  };

  return (
    <div>
      <textarea
        id={id}
        value={text}
        onChange={(event) => change(event.target.value)}
        rows={rows}
        spellCheck={false}
        aria-label={label}
        aria-invalid={invalid || Boolean(error) || undefined}
        aria-describedby={describedBy}
        className={cn(INPUT, "block resize-y font-mono text-xs leading-relaxed")}
        placeholder={placeholder ?? (jsonType === "array" ? "[ … ]" : "{ … }")}
      />
      {error ? (
        <p className="mt-1 text-xs text-destructive" role="status">
          {error}
        </p>
      ) : null}
    </div>
  );
}
