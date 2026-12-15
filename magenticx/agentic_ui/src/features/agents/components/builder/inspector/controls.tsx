import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Eye, PenLine } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { MarkdownRenderer } from "@/shared/ui/markdownRenderer";
import { ModelPicker } from "@/shared/ui/model-picker";
import type { Provider, ProviderModelGroup } from "@/shared/lib/types";
import { byteLength, MAX_FILE_BYTES } from "@/features/agents/lib/agentRules";
import { formatBytes, formatNumber } from "@/shared/lib/i18n/format";

/**
 * The inspector's two richer controls, shared by the main agent and its team:
 * the instructions editor (write / preview, with its size against the file
 * limit) and the model picker (with "inherit" for a sub-agent).
 */

/**
 * The builder's model field: the shared picker (plan 47's picker rule — only
 * models of the user's active providers, grouped, with each one's context
 * window and reasoning), with "Same as above" for a sub-agent. A saved model
 * whose provider is off stays shown, with the chip that says why; the
 * server's issue says why it cannot be saved.
 */
export function ModelSelect({
  id,
  value,
  groups,
  providers,
  loading,
  onChange,
  inheritLabel,
  invalid,
  describedBy,
}: {
  id: string;
  /** A model spec, or "" to inherit (only with `inheritLabel`). */
  value: string;
  groups: readonly ProviderModelGroup[];
  providers: readonly Provider[];
  loading?: boolean;
  onChange: (value: string) => void;
  /** Offer "inherit": the label of the model it would inherit. */
  inheritLabel?: string;
  invalid?: boolean;
  describedBy?: string;
}) {
  return (
    <ModelPicker
      id={id}
      value={value}
      groups={groups}
      providers={providers}
      loading={loading}
      onChange={onChange}
      inheritLabel={inheritLabel}
      invalid={invalid}
      aria-describedby={describedBy}
    />
  );
}

/**
 * Instructions: a monospace editor with a Preview of the markdown, and its size
 * against the per-file limit (the server's — each prompt is one file).
 */
export function InstructionsEditor({
  id,
  value,
  onChange,
  onBlur,
  placeholder,
  minRows = 12,
  invalid,
  describedBy,
  fileName,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  placeholder: string;
  minRows?: number;
  invalid?: boolean;
  describedBy?: string;
  /** Where it is saved, for the counter line (`AGENT.md`). */
  fileName: string;
}) {
  const { t } = useTranslation("agents");
  const [preview, setPreview] = useState(false);
  const bytes = byteLength(value);
  const near = bytes > MAX_FILE_BYTES * 0.9;
  return (
    <div className="flex flex-col gap-1.5">
      <div className="overflow-hidden rounded-xl border border-border/70 bg-background/70 transition-[border-color,box-shadow] focus-within:border-primary/50 focus-within:ring-2 focus-within:ring-primary/25 aria-[invalid=true]:border-destructive/60"
        aria-invalid={invalid || undefined}
      >
        <div className="flex items-center justify-between gap-2 border-b border-border/50 bg-muted/25 px-1.5 py-1">
          <div role="tablist" aria-label={t("inspector.editor.view")} className="flex items-center gap-0.5">
            {(
              [
                { key: false, label: t("inspector.editor.write"), Icon: PenLine },
                { key: true, label: t("inspector.editor.preview"), Icon: Eye },
              ] as const
            ).map(({ key, label, Icon }) => (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={preview === key}
                onClick={() => setPreview(key)}
                className={cn(
                  "inline-flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors focus-ring [@media(pointer:coarse)]:min-h-11",
                  preview === key
                    ? "bg-background text-foreground shadow-sm"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <Icon className="h-3 w-3" aria-hidden />
                {label}
              </button>
            ))}
          </div>
          <span className="pr-1 font-mono text-[11px] text-muted-foreground">{fileName}</span>
        </div>
        {preview ? (
          <div
            className="scrollbar-muted max-h-[28rem] overflow-y-auto px-3.5 py-3"
            style={{ minHeight: `${minRows * 1.25 + 1.5}rem` }}
          >
            {value.trim() ? (
              <MarkdownRenderer content={value} className="prose-p:my-1.5 text-[13px]" />
            ) : (
              <p className="text-xs text-muted-foreground">{t("inspector.editor.nothingToPreview")}</p>
            )}
          </div>
        ) : (
          <textarea
            id={id}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onBlur={onBlur}
            rows={minRows}
            placeholder={placeholder}
            spellCheck
            aria-invalid={invalid || undefined}
            aria-describedby={describedBy}
            className="block w-full resize-y bg-transparent px-3.5 py-3 font-mono text-xs leading-relaxed text-foreground placeholder:text-muted-foreground/70 focus-visible:outline-none"
          />
        )}
      </div>
      <p
        className={cn(
          "text-right text-[11px] tabular-nums",
          near ? "text-[hsl(var(--warning))]" : "text-muted-foreground",
        )}
        aria-live="polite"
      >
        {t("inspector.editor.size", {
          count: value.length,
          chars: formatNumber(value.length),
          size: formatBytes(bytes),
          max: formatBytes(MAX_FILE_BYTES),
        })}
      </p>
    </div>
  );
}
