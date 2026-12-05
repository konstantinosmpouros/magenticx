import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { ResponsiveModal } from "@/shared/ui/responsive-modal";
import { StepUpNotice } from "@/shared/ui/step-up-notice";
import { cn } from "@/shared/lib/utils";
import type { CustomServerCreate, CustomServerUpdate, Provider } from "@/shared/lib/types";
import type { CustomServerField, CustomServerOutcome } from "@/features/settings/hooks/useCustomServers";

// The MCP tab's dialog buttons: compact pills, a 44px hit area without growing on screen.
const PILL = "h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold relative after:absolute after:-inset-1 after:content-['']";
const NAME_MAX = 48;
const URL_MAX = 300;

/** The client's first look at an address (the bridge decides; the egress proxy is the real guard). */
function urlProblem(text: string): string | null {
  const value = text.trim();
  if (!value) return "Enter the server's address.";
  if (!/^https:\/\//i.test(value)) return "Use an https:// address.";
  try {
    const url = new URL(value);
    if (url.username || url.password) return "Leave the user name and password out of the address: put a key below.";
    if (!url.hostname) return "Enter the server's address.";
  } catch {
    return "This is not a valid address.";
  }
  return value.length > URL_MAX ? `Keep the address under ${URL_MAX} characters.` : null;
}

/**
 * The form inside the dialog, its own component so its state — the typed key
 * above all — goes when the dialog closes. Add asks for a name, the base URL
 * and an optional key; Edit for the name and the URL (a key is replaced from
 * the row). The key is cleared from state the moment the form is sent.
 */
function CustomServerForm({
  server,
  busy,
  stepUp,
  onCreate,
  onUpdate,
  onDone,
  onCancel,
}: {
  server: Provider | null;
  busy: boolean;
  stepUp: { pending: boolean; cancel: () => void };
  onCreate: (server: CustomServerCreate) => Promise<CustomServerOutcome>;
  onUpdate: (server: Provider, change: CustomServerUpdate) => Promise<CustomServerOutcome>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const ids = { name: useId(), url: useId(), key: useId(), urlHint: useId(), keyHint: useId() };
  const editing = server !== null;
  const [name, setName] = useState(server?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(server?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [errors, setErrors] = useState<Partial<Record<CustomServerField, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  // What the server itself said when it refused the key, shown under our sentence.
  const [serverSaid, setServerSaid] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const urlRef = useRef<HTMLInputElement>(null);
  const keyRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    nameRef.current?.focus();
  }, []);

  const focusField = (field: CustomServerField) =>
    (field === "name" ? nameRef : field === "baseUrl" ? urlRef : keyRef).current?.focus();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const trimmedName = name.trim();
    const nameError = trimmedName ? null : "Give the server a name.";
    const urlError = urlProblem(baseUrl);
    if (nameError || urlError) {
      setErrors({ ...(nameError ? { name: nameError } : {}), ...(urlError ? { baseUrl: urlError } : {}) });
      focusField(nameError ? "name" : "baseUrl");
      return;
    }
    setErrors({});
    setFormError(null);
    setServerSaid(null);
    const url = baseUrl.trim();
    let outcome: CustomServerOutcome;
    if (editing) {
      const change: CustomServerUpdate = {};
      if (trimmedName !== server.name) change.name = trimmedName;
      if (url !== server.baseUrl) change.baseUrl = url;
      if (!change.name && !change.baseUrl) {
        onDone();
        return;
      }
      outcome = await onUpdate(server, change);
    } else {
      const key = apiKey.trim();
      // Cleared before the request goes: the key is never kept while it travels.
      setApiKey("");
      outcome = await onCreate({ name: trimmedName, baseUrl: url, ...(key ? { apiKey: key } : {}) });
    }
    if (outcome.kind === "saved") onDone();
    else if (outcome.kind === "invalid") {
      if (outcome.field) {
        setErrors({ [outcome.field]: outcome.message });
        setServerSaid(outcome.providerMessage ?? null);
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
            maxLength={NAME_MAX}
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
            maxLength={URL_MAX}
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
              {editing && server.needsKey ? " A new address is tested again and switched off; it asks you to confirm it's you." : ""}
            </p>
          )}
        </div>

        {editing ? null : (
          <div className="space-y-1.5">
            <label htmlFor={ids.key} className="block text-[13px] font-medium text-foreground">
              API key <span className="font-normal text-muted-foreground">· optional</span>
            </label>
            <Input
              id={ids.key}
              ref={keyRef}
              type="password"
              value={apiKey}
              onChange={(event) => {
                setApiKey(event.target.value);
                if (errors.apiKey) setErrors((prev) => ({ ...prev, apiKey: undefined }));
                if (serverSaid) setServerSaid(null);
              }}
              placeholder="Leave empty if the server needs none"
              aria-invalid={Boolean(errors.apiKey) || undefined}
              aria-describedby={errors.apiKey ? `${ids.key}-error` : ids.keyHint}
              // An API key, not the user's password: managers should neither offer nor keep it.
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              data-1p-ignore=""
              data-lpignore="true"
              data-bwignore=""
              disabled={busy}
              className="h-10 rounded-xl font-mono text-[13px] aria-[invalid=true]:border-destructive"
            />
            {errors.apiKey ? (
              <div className="space-y-1">
                {fieldError("apiKey", ids.key)}
                {serverSaid ? (
                  <p className="whitespace-pre-line break-words text-xs text-destructive/80">
                    {name.trim() || "The server"} says: “{serverSaid}”
                  </p>
                ) : null}
              </div>
            ) : (
              <p id={ids.keyHint} className="text-xs text-muted-foreground">
                Stored encrypted, never shown again. A key asks you to confirm it's you with Microsoft.
              </p>
            )}
          </div>
        )}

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
          {busy ? "Testing…" : editing ? "Save" : "Add and test"}
        </Button>
      </div>
    </form>
  );
}

/**
 * "Add a custom server" and Edit (plan 47 §3.12): a Dialog on a wide screen,
 * a bottom Sheet on a phone (the shared `ResponsiveModal`, as the MCP tab
 * adds its servers). The server is tested at once on Add — `GET {base}/models`
 * through the platform's egress proxy — and joins the list as validated, or
 * as saved-not-tested when it could not be reached.
 */
export function CustomServerDialog({
  open,
  onOpenChange,
  compact,
  server,
  busy,
  stepUp,
  onCreate,
  onUpdate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  compact: boolean;
  /** The server to edit; null to add one. */
  server: Provider | null;
  busy: boolean;
  stepUp: { pending: boolean; cancel: () => void };
  onCreate: (server: CustomServerCreate) => Promise<CustomServerOutcome>;
  onUpdate: (server: Provider, change: CustomServerUpdate) => Promise<CustomServerOutcome>;
}) {
  const close = () => onOpenChange(false);
  return (
    <ResponsiveModal
      open={open}
      onOpenChange={onOpenChange}
      compact={compact}
      title={server ? `Edit ${server.name}` : "Add a custom server"}
      description={
        server
          ? "Rename it, or point it at another address."
          : "Any OpenAI-compatible server: vLLM, Ollama or LM Studio behind a public https address, OpenRouter, a company gateway. It's tested and turned on for you; its models join your pickers."
      }
    >
      <CustomServerForm
        server={server}
        busy={busy}
        stepUp={stepUp}
        onCreate={onCreate}
        onUpdate={onUpdate}
        onDone={close}
        onCancel={close}
      />
    </ResponsiveModal>
  );
}
