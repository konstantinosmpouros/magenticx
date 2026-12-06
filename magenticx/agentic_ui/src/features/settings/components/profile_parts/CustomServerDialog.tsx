import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { cn } from "@/shared/lib/utils";
import type { CustomServerUpdate, Provider } from "@/shared/lib/types";
import type { CustomServerField, CustomServerOutcome } from "@/features/settings/hooks/useCustomServers";
import { customServerUrlProblem, SERVER_NAME_MAX, SERVER_URL_MAX } from "@/features/settings/lib/customServers";

// The MCP tab's dialog buttons: compact pills, a 44px hit area without growing on screen.
const PILL = "h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold relative after:absolute after:-inset-1 after:content-['']";
/**
 * The form inside the dialog, its own component so its state goes when the
 * dialog closes: the name and the URL (a key is replaced from the row; a
 * server is added from the list's last row, `CustomServerAddRow`).
 */
function CustomServerForm({
  server,
  busy,
  stepUp,
  onUpdate,
  onDone,
  onCancel,
}: {
  server: Provider;
  busy: boolean;
  stepUp: { pending: boolean; cancel: () => void };
  onUpdate: (server: Provider, change: CustomServerUpdate) => Promise<CustomServerOutcome>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const ids = { name: useId(), url: useId(), urlHint: useId() };
  const [name, setName] = useState(server.name);
  const [baseUrl, setBaseUrl] = useState(server.baseUrl ?? "");
  const [errors, setErrors] = useState<Partial<Record<CustomServerField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  const focusField = (field: CustomServerField) =>
    (field === "name" ? nameRef : urlRef).current?.focus();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmedName = name.trim();
    const nameError = trimmedName ? null : "Give the server a name.";
    const urlError = customServerUrlProblem(baseUrl);
    if (nameError || urlError) {
      setErrors({ ...(nameError ? { name: nameError } : {}), ...(urlError ? { baseUrl: urlError } : {}) });
      focusField(nameError ? "name" : "baseUrl");
      return;
    }
    setErrors({});
    setFormError(null);
    const url = baseUrl.trim();
    const change: CustomServerUpdate = {};
    if (trimmedName !== server.name) change.name = trimmedName;
    if (url !== server.baseUrl) change.baseUrl = url;
    if (!change.name && !change.baseUrl) {
      onDone();
      return;
    }
    const outcome = await onUpdate(server, change);
    if (outcome.kind === "saved") onDone();
    else if (outcome.kind === "invalid") {
      if (outcome.field && outcome.field !== "apiKey") {
        setErrors({ [outcome.field]: outcome.message });
        focusField(outcome.field);
      } else if (outcome.message) setFormError(outcome.message);
    }
  };

  const fieldError = (field: CustomServerField, id: string) =>
    errors[field] ? (
      <p id={`${id}-error`} role="alert" className="text-xs text-destructive">
        {errors[field]}
      </p>
    ) : null;

  return (
    <form onSubmit={(event) => void submit(event)} className="flex min-h-0 flex-1 flex-col" noValidate>
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 pb-4 pt-1">
        <div className="space-y-1.5">
          <label htmlFor={ids.name} className="block text-[13px] font-medium text-foreground">
            Name
          </label>
          <Input
            id={ids.name}
            ref={nameRef}
            value={name}
            maxLength={SERVER_NAME_MAX}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) setErrors((prev) => ({ ...prev, name: undefined }));
            }}
            placeholder="Team vLLM"
            autoComplete="off"
            aria-invalid={Boolean(errors.name) || undefined}
            aria-describedby={errors.name ? `${ids.name}-error` : undefined}
            disabled={busy}
            className="h-10 rounded-xl aria-[invalid=true]:border-destructive"
          />
          {fieldError("name", ids.name)}
        </div>

        <div className="space-y-1.5">
          <label htmlFor={ids.url} className="block text-[13px] font-medium text-foreground">
            Base URL
          </label>
          <Input
            id={ids.url}
            ref={urlRef}
            type="url"
            inputMode="url"
            value={baseUrl}
            maxLength={SERVER_URL_MAX}
            onChange={(event) => {
              setBaseUrl(event.target.value);
              if (errors.baseUrl) setErrors((prev) => ({ ...prev, baseUrl: undefined }));
            }}
            placeholder="https://llm.example.com/v1"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={Boolean(errors.baseUrl) || undefined}
            aria-describedby={errors.baseUrl ? `${ids.url}-error` : ids.urlHint}
            disabled={busy}
            className="h-10 rounded-xl font-mono text-[13px] aria-[invalid=true]:border-destructive"
          />
          {errors.baseUrl ? (
            fieldError("baseUrl", ids.url)
          ) : (
            <p id={ids.urlHint} className="text-xs text-muted-foreground">
              The address its OpenAI-style <span className="font-mono">/models</span> answers under. https only, and
              public addresses only: private and local ones are refused.
              {server.needsKey ? " A new address is tested again and switched off; it asks you to confirm it's you." : ""}
            </p>
          )}
        </div>

        {formError ? (
          <p role="alert" className="rounded-xl border border-destructive/35 bg-destructive/[0.07] px-3 py-2 text-xs text-destructive">
            {formError}
          </p>
        ) : null}
        {stepUp.pending ? <StepUpNotice onCancel={stepUp.cancel} /> : null}
      </div>
      <div className="flex items-center justify-end gap-2 border-t border-border/70 px-5 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 sm:pb-4">
        <Button type="button" variant="ghost" onClick={onCancel} className={cn(PILL, "font-medium")}>
          Cancel
        </Button>
        <Button type="submit" disabled={busy} aria-busy={busy || undefined} className={PILL}>
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {busy ? "Testing…" : "Save"}
        </Button>
      </div>
    </form>
  );
}

/**
 * A custom server's Edit (plan 47 §3.12): a Dialog on a wide screen, a bottom
 * Sheet on a phone (the shared `ResponsiveModal`). Adding one happens in the
 * list itself (`CustomServerAddRow`).
 */
export function CustomServerDialog({
  open,
  onOpenChange,
  compact,
  server,
  busy,
  stepUp,
  onUpdate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  /** The server to edit (null while closed). */
  server: Provider | null;
  busy: boolean;
  stepUp: { pending: boolean; cancel: () => void };
  onUpdate: (server: Provider, change: CustomServerUpdate) => Promise<CustomServerOutcome>;
}) {
  const close = () => onOpenChange(false);
  return (
    <ResponsiveModal
      open={open && server !== null}
      onOpenChange={onOpenChange}
      compact={compact}
      title={server ? `Edit ${server.name}` : "Edit server"}
      description="Rename it, or point it at another address."
    >
      {server ? (
        <CustomServerForm
          server={server}
          busy={busy}
          stepUp={stepUp}
          onUpdate={onUpdate}
          onDone={close}
          onCancel={close}
        />
      ) : null}
    </ResponsiveModal>
  );
}
