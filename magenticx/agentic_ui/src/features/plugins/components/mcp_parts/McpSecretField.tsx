import { useId } from "react";
import { useTranslation } from "react-i18next";
import { KeyRound } from "lucide-react";

import { Input } from "@/shared/ui/input";
import { SECRET_INPUT_PROPS } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import type { McpSecretAction } from "@/shared/lib/types";

/**
 * A write-only key field: an authorization token or a custom header's value
 * (plan 46). The value is never shown back — not even the one just typed is
 * revealable — and a saved one is only described: "Saved · ends in abcd ·
 * last used 2 h ago" (the hint and date only inside the fresh-sign-in
 * window), with Replace and Clear.
 *
 * The input asks password managers not to offer or save it
 * (`autoComplete="new-password"` and the managers' own opt-out attributes):
 * these are API keys for a server, not the user's password.
 */
export function McpSecretField({
  label,
  hint,
  savedLine,
  action,
  onAction,
  value,
  onChange,
  placeholder,
  disabled,
}: {
  label: string;
  /** One line under the label: what the key is for. */
  hint?: string;
  /** The saved key's line, or null when nothing is saved. */
  savedLine: string | null;
  action: McpSecretAction;
  onAction: (action: McpSecretAction) => void;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
}) {
  const { t } = useTranslation("plugins");
  const id = useId();
  const hintId = useId();
  const saved = savedLine !== null;
  const editing = !saved || action === "replace";

  return (
    <div className="space-y-1.5">
      <label htmlFor={editing ? id : undefined} id={`${id}-label`} className="block text-[13px] font-medium text-foreground">
        {label}
      </label>
      {hint ? (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint}
        </p>
      ) : null}
      {editing ? (
        <div className="flex items-center gap-2">
          <Input
            id={id}
            type="password"
            value={value}
            onChange={(event) => onChange(event.target.value)}
            placeholder={placeholder ?? (saved ? t("secret.pasteNew") : t("key.optional"))}
            aria-describedby={hint ? hintId : undefined}
            {...SECRET_INPUT_PROPS}
            disabled={disabled}
            className="font-mono"
          />
          {saved ? (
            <button
              type="button"
              onClick={() => onAction("keep")}
              className="relative shrink-0 rounded-full px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
            >
              {t("secret.keepSaved")}
            </button>
          ) : null}
        </div>
      ) : (
        <div
          role="group"
          aria-labelledby={`${id}-label`}
          className="flex min-h-10 items-center gap-2 rounded-xl border border-border/70 bg-muted/30 px-3 py-1.5"
        >
          <KeyRound className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-[13px] tabular-nums",
              action === "clear" ? "text-muted-foreground line-through" : "text-foreground",
            )}
          >
            {savedLine}
          </span>
          {action === "clear" ? (
            <>
              <span className="text-xs text-destructive">{t("secret.clearedOnSave")}</span>
              <SmallAction onClick={() => onAction("keep")} label={t("secret.undo")} />
            </>
          ) : (
            <>
              <SmallAction onClick={() => onAction("replace")} label={t("secret.replace")} />
              <SmallAction onClick={() => onAction("clear")} label={t("secret.clear")} />
            </>
          )}
        </div>
      )}
    </div>
  );
}

/** A compact text action with an invisible 44px hit area (phone density stays). */
function SmallAction({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="relative shrink-0 rounded-full px-2 py-1 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-ring after:absolute after:-inset-x-1 after:-inset-y-2.5 after:content-['']"
    >
      {label}
    </button>
  );
}
