import * as React from "react";
import { Check, Eraser, KeyRound, Loader2, PenLine, X } from "lucide-react";

import type { WorkflowTemplatePath } from "@/shared/lib/types";
import { SECRET_INPUT_PROPS } from "@/shared/lib/consts";
import { INPUT_SM } from "@/features/workflows/lib/builder/consts";
import {
  SECRET_HEADER_REF,
  isTemplateValue,
  secretHeaderState,
} from "@/features/workflows/lib/builder/secretHeaders";
import { useHeaderSecret } from "@/features/workflows/hooks/useHeaderSecret";
import { TemplateField } from "./TemplateField";
import { useTranslation } from "react-i18next";

/**
 * The value of a secret-looking header in an HTTP request step (plan 50 §9):
 * write-only. A saved value shows as "•••• Saved" with Replace and Remove and
 * is never echoed — not even the one just typed. Saving sends it to the
 * user's secrets store (`PUT …/header-secrets`) and puts `[saved secret]` in
 * the draft. A value with a `{{ … }}` reference is not a secret: it is kept
 * in the draft as typed and rendered at run time.
 *
 * Built here rather than taken from the Plugins key field (`McpSecretField`)
 * because a feature never imports another feature; it keeps that field's look
 * (key icon, muted saved line, compact actions with invisible 44px hit areas)
 * at a map row's compact size.
 */
export function SecretHeaderField({
  nodeId,
  header,
  value,
  onChange,
  paths,
  ariaLabel,
}: {
  nodeId: string;
  header: string;
  value: unknown;
  onChange: (value: string) => void;
  paths: readonly WorkflowTemplatePath[];
  ariaLabel: string;
}) {
  const { t } = useTranslation(["workflows", "common"]);
  const state = secretHeaderState(value);
  const { save, remove, busy } = useHeaderSecret(nodeId);
  const [replacing, setReplacing] = React.useState(false);
  const [typed, setTyped] = React.useState("");
  const [error, setError] = React.useState<string | null>(null);
  const errorId = React.useId();

  if (state === "template" && !replacing) {
    return (
      <TemplateField
        value={typeof value === "string" ? value : ""}
        onChange={(next) => {
          if (!next.trim() || isTemplateValue(next)) {
            onChange(next);
            return;
          }
          // The reference was typed over with a plain value: that is a secret
          // now, so it moves to the write-only field and leaves the draft.
          setTyped(next);
          setReplacing(true);
          onChange("");
        }}
        paths={paths}
        small
        placeholder={t("secretHeader.valuePlaceholder", { template: "{{…}}" })}
        ariaLabel={ariaLabel}
      />
    );
  }

  const commit = async () => {
    const next = typed.trim();
    if (!next) return;
    if (!header.trim()) {
      setError(t("secretHeader.nameFirst"));
      return;
    }
    if (isTemplateValue(next)) {
      // A reference to an input or an earlier step: not a secret, kept as typed.
      onChange(next);
      setTyped("");
      setReplacing(false);
      setError(null);
      return;
    }
    const failed = await save(header.trim(), next);
    if (failed) {
      setError(failed);
      return;
    }
    setTyped("");
    setReplacing(false);
    setError(null);
    onChange(SECRET_HEADER_REF);
  };

  const clear = async () => {
    const failed = await remove(header.trim());
    if (failed) {
      setError(failed);
      return;
    }
    setError(null);
    onChange("");
  };

  if (state === "saved" && !replacing) {
    return (
      <div className="min-w-0 flex-1">
        <div
          role="group"
          aria-label={t("secretHeader.savedAria", { label: ariaLabel })}
          className="flex min-h-[30px] items-center gap-1 rounded-lg border border-border/70 bg-muted/30 px-2 py-1 sm:gap-1.5 sm:px-2.5"
        >
          <KeyRound className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate text-[13px] text-foreground">
            {/* The dots only where there is room: a phone row keeps "Saved" and its actions. */}
            <span aria-hidden className="mr-1 hidden tracking-[0.12em] sm:inline">
              ••••
            </span>
            {t("secretHeader.saved")}
          </span>
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin text-muted-foreground" aria-hidden />
          ) : null}
          <TextAction
            label={t("secretHeader.replace")}
            icon={<PenLine className="h-3.5 w-3.5" aria-hidden />}
            onClick={() => setReplacing(true)}
            disabled={busy}
          />
          <TextAction
            label={t("common:actions.remove")}
            icon={<Eraser className="h-3.5 w-3.5" aria-hidden />}
            onClick={() => void clear()}
            disabled={busy}
          />
        </div>
        {error ? (
          <p className="mt-0.5 text-[11px] leading-snug text-destructive" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-1">
        <input
          type="password"
          value={typed}
          onChange={(event) => {
            setTyped(event.target.value);
            setError(null);
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              void commit();
            } else if (event.key === "Escape" && replacing) {
              event.preventDefault();
              setReplacing(false);
              setTyped("");
            }
          }}
          placeholder={replacing ? t("secretHeader.pasteNew") : t("secretHeader.paste")}
          aria-label={ariaLabel}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          disabled={busy}
          {...SECRET_INPUT_PROPS}
          className={`${INPUT_SM} font-mono`}
        />
        {busy ? (
          <Loader2
            className="mx-1 h-3.5 w-3.5 flex-shrink-0 animate-spin text-muted-foreground"
            aria-hidden
          />
        ) : typed.trim() ? (
          <TextAction
            label={t("common:actions.save")}
            icon={<Check className="h-3.5 w-3.5" aria-hidden />}
            onClick={() => void commit()}
          />
        ) : null}
        {replacing && !busy ? (
          <TextAction
            label={t("secretHeader.keep")}
            icon={<X className="h-3.5 w-3.5" aria-hidden />}
            onClick={() => {
              setReplacing(false);
              setTyped("");
              setError(null);
            }}
          />
        ) : null}
      </div>
      {error ? (
        <p id={errorId} className="mt-0.5 text-[11px] leading-snug text-destructive" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A compact text action with an invisible 44px hit area (phone density stays). */
function TextAction({
  label,
  onClick,
  disabled,
  icon,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  /** Shown instead of the label (which then names the button for screen readers and the tooltip). */
  icon?: React.ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={icon ? label : undefined}
      title={icon ? label : undefined}
      className="relative inline-flex flex-shrink-0 items-center gap-1 rounded-md px-1 py-0.5 sm:px-1.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-ring disabled:cursor-not-allowed disabled:opacity-50 after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-['']"
    >
      {icon ?? label}
    </button>
  );
}
