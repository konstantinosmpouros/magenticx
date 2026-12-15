import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Loader2, Plus, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/shared/ui/button";
import { SECRET_INPUT_PROPS } from "@/shared/lib/consts";
import { WORKSPACE_ID_PATTERN, WORKSPACE_PROVIDER_ID } from "@/shared/lib/providers";
import { cn } from "@/shared/lib/utils";
import type { Provider } from "@/shared/lib/types";
import type { SaveKeyOutcome } from "@/features/settings/hooks/useProviders";
import { ADD_LINK, PILL_FIELD, PILL_INPUT } from "@/features/settings/lib/inlineFields";

/**
 * The write-only key field that takes the row's place (Settings → Providers):
 * one pill with Save and ✕ inside, Enter saves. The value lives only in this
 * component's state: it is handed to `onSave` for the one request and cleared
 * the moment the form is sent, and it goes with the component when the form
 * closes. Nothing ever fills it back in.
 *
 * Anthropic's form also takes a workspace id (optional, not a secret: shown
 * and prefilled), folded under "+ Workspace ID" unless one is already set. A
 * refused key shows what the provider itself said, when it said anything.
 */
export function ProviderKeyForm({
  provider,
  busy,
  onSave,
  onCancel,
}: {
  provider: Provider;
  busy: boolean;
  onSave: (apiKey: string, workspaceId?: string | null) => Promise<SaveKeyOutcome>;
  onCancel: () => void;
}) {
  const { t } = useTranslation(["settings", "common"]);
  const id = useId();
  const withWorkspace = provider.id === WORKSPACE_PROVIDER_ID;
  const [value, setValue] = useState("");
  const [workspace, setWorkspace] = useState(provider.workspaceId ?? "");
  const [workspaceOpen, setWorkspaceOpen] = useState(Boolean(provider.workspaceId));
  const [workspaceInvalid, setWorkspaceInvalid] = useState(false);
  // null: not refused; "": refused without the provider's own words.
  const [rejected, setRejected] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLInputElement>(null);
  // A custom server saved without a key gets its first one here.
  const replacing = provider.state !== "not_configured" && provider.needsKey;
  const name = provider.kind === "custom" ? provider.name || t("keyForm.theServer") : provider.name;

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const apiKey = value.trim();
    if (!apiKey || busy) return;
    const workspaceId = workspace.trim();
    if (withWorkspace && workspaceId && !WORKSPACE_ID_PATTERN.test(workspaceId)) {
      setWorkspaceInvalid(true);
      workspaceRef.current?.focus();
      return;
    }
    // Cleared before the request goes: the key is never kept while it travels.
    setValue("");
    setRejected(null);
    const outcome = withWorkspace ? await onSave(apiKey, workspaceId || null) : await onSave(apiKey);
    if (outcome.kind === "rejected") {
      setRejected(outcome.providerMessage ?? "");
      inputRef.current?.focus();
    }
  };

  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="min-w-0 flex-1 space-y-1.5"
      aria-label={t("keyForm.form", { name: provider.name })}
    >
      <div
        className={cn(
          PILL_FIELD,
          rejected !== null ? "border-destructive" : "border-primary/70",
        )}
      >
        <input
          id={id}
          ref={inputRef}
          type="password"
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            if (rejected !== null) setRejected(null);
          }}
          aria-label={replacing ? t("keyForm.newKey") : t("keyForm.key")}
          placeholder={replacing ? t("keyForm.pasteNew") : t("keyForm.paste")}
          aria-describedby={`${id}-hint`}
          aria-invalid={rejected !== null || undefined}
          {...SECRET_INPUT_PROPS}
          disabled={busy}
          className={cn(PILL_INPUT, "font-mono")}
        />
        <Button type="submit" size="sm" disabled={busy || !value.trim()} className="h-7 shrink-0 rounded-full px-3.5 text-xs">
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? t("keyForm.testing") : t("common:actions.save")}
        </Button>
        <button
          type="button"
          onClick={onCancel}
          aria-label={t("common:actions.cancel")}
          className="relative grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>

      {withWorkspace && !workspaceOpen ? (
        <button
          type="button"
          onClick={() => {
            setWorkspaceOpen(true);
            requestAnimationFrame(() => workspaceRef.current?.focus());
          }}
          className={ADD_LINK}
        >
          <Plus className="h-3 w-3" aria-hidden /> {t("keyForm.workspaceId")}
        </button>
      ) : null}
      {withWorkspace && workspaceOpen ? (
        <div className="flex items-center gap-2">
          <div className={cn(PILL_FIELD, "flex-1 pr-3.5", workspaceInvalid ? "border-destructive" : "border-border")}>
            <input
              ref={workspaceRef}
              value={workspace}
              maxLength={100}
              onChange={(event) => {
                setWorkspace(event.target.value);
                if (workspaceInvalid) setWorkspaceInvalid(false);
              }}
              aria-label={t("keyForm.workspaceLabel")}
              placeholder={t("keyForm.workspacePlaceholder")}
              // Not a secret, but no manager should fill it either.
              {...SECRET_INPUT_PROPS}
              autoComplete="off"
              aria-invalid={workspaceInvalid || undefined}
              disabled={busy}
              className={cn(PILL_INPUT, "font-mono")}
            />
          </div>
          <span className="shrink-0 text-[11px] text-muted-foreground">{t("keyForm.optional")}</span>
        </div>
      ) : null}

      {rejected !== null ? (
        <div id={`${id}-hint`} role="alert" className="space-y-0.5 px-1 text-xs">
          <p className="text-destructive">{t("keyForm.rejected", { name })}</p>
          {rejected ? (
            <p className="whitespace-pre-line break-words text-destructive/80">
              {t("keyForm.says", { name, message: rejected })}
            </p>
          ) : null}
        </div>
      ) : workspaceInvalid ? (
        <p id={`${id}-hint`} role="alert" className="px-1 text-xs text-destructive">
          {t("keyForm.workspaceInvalid")}
        </p>
      ) : (
        <p id={`${id}-hint`} className="px-1 text-[11px] text-muted-foreground">
          {t("keyForm.hint")}
        </p>
      )}
    </form>
  );
}
