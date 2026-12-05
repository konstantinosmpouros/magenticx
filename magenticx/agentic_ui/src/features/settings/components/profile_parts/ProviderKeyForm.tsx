import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { SECRET_INPUT_PROPS } from "@/shared/lib/consts";
import { WORKSPACE_ID_PATTERN, WORKSPACE_PROVIDER_ID } from "@/shared/lib/providers";
import type { Provider } from "@/shared/lib/types";
import type { SaveKeyOutcome } from "@/features/settings/hooks/useProviders";

/**
 * The write-only key form under a row. The value lives only in this
 * component's state: it is handed to `onSave` for the one request and cleared
 * the moment the form is sent, and it goes with the component when the form
 * closes. Nothing ever fills it back in.
 *
 * Anthropic's form also takes a workspace id (optional, not a secret: shown
 * and prefilled), for a key that is not scoped to one workspace. A refused
 * key shows what the provider itself said, when it said anything.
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
  const id = useId();
  const workspaceFieldId = useId();
  const withWorkspace = provider.id === WORKSPACE_PROVIDER_ID;
  const [value, setValue] = useState("");
  const [workspace, setWorkspace] = useState(provider.workspaceId ?? "");
  const [workspaceInvalid, setWorkspaceInvalid] = useState(false);
  // null: not refused; "": refused without the provider's own words.
  const [rejected, setRejected] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const workspaceRef = useRef<HTMLInputElement>(null);
  // A custom server saved without a key gets its first one here.
  const replacing = provider.state !== "not_configured" && provider.needsKey;
  const name = provider.kind === "custom" ? provider.name || "The server" : provider.name;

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

  const keyInput = (
    <Input
      id={id}
      ref={inputRef}
      type="password"
      value={value}
      onChange={(event) => {
        setValue(event.target.value);
        if (rejected !== null) setRejected(null);
      }}
      placeholder={provider.kind === "custom" ? "Paste the server's key" : `Paste your ${provider.name} key`}
      aria-describedby={`${id}-hint`}
      aria-invalid={rejected !== null || undefined}
      {...SECRET_INPUT_PROPS}
      disabled={busy}
      className="h-9 min-w-0 flex-1 rounded-xl font-mono text-[13px] aria-[invalid=true]:border-destructive"
    />
  );
  const buttons = (
    <div className="flex shrink-0 items-center gap-1.5">
      <Button type="submit" size="sm" disabled={busy || !value.trim()} className="h-9 rounded-full px-4">
        {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
        {busy ? "Testing…" : "Save and test"}
      </Button>
      <Button type="button" size="sm" variant="ghost" onClick={onCancel} className="h-9 rounded-full px-3">
        Cancel
      </Button>
    </div>
  );
  const keyLine =
    rejected !== null ? (
      <div id={`${id}-hint`} role="alert" className="space-y-1 text-xs">
        <p className="text-destructive">{name} rejected this key. Nothing was saved: check it and paste it again.</p>
        {rejected ? (
          <p className="whitespace-pre-line break-words text-destructive/80">
            {name} says: “{rejected}”
          </p>
        ) : null}
      </div>
    ) : (
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        Stored encrypted, never shown again. Saving asks you to confirm it's you with Microsoft.
      </p>
    );

  return (
    <form onSubmit={(event) => void submit(event)} className="space-y-2" aria-label={`${provider.name} API key`}>
      <label htmlFor={id} className="block text-[13px] font-medium text-foreground">
        {replacing ? "New API key" : "API key"}
      </label>
      {withWorkspace ? (
        <>
          {keyInput}
          {keyLine}
          <label htmlFor={workspaceFieldId} className="block pt-1 text-[13px] font-medium text-foreground">
            Workspace ID <span className="font-normal text-muted-foreground">· optional</span>
          </label>
          <Input
            id={workspaceFieldId}
            ref={workspaceRef}
            value={workspace}
            maxLength={100}
            onChange={(event) => {
              setWorkspace(event.target.value);
              if (workspaceInvalid) setWorkspaceInvalid(false);
            }}
            placeholder="wrkspc_…"
            // Not a secret, but no manager should fill it either.
            {...SECRET_INPUT_PROPS}
            autoComplete="off"
            aria-invalid={workspaceInvalid || undefined}
            aria-describedby={`${workspaceFieldId}-hint`}
            disabled={busy}
            className="h-9 rounded-xl font-mono text-[13px] aria-[invalid=true]:border-destructive"
          />
          {workspaceInvalid ? (
            <p id={`${workspaceFieldId}-hint`} role="alert" className="text-xs text-destructive">
              A workspace ID has only letters, digits, “_” and “-” (up to 100).
            </p>
          ) : (
            <p id={`${workspaceFieldId}-hint`} className="text-xs text-muted-foreground">
              Only needed for keys not scoped to a workspace — or create a workspace key in the Anthropic Console.
            </p>
          )}
          <div className="flex justify-end pt-1">{buttons}</div>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {keyInput}
            {buttons}
          </div>
          {keyLine}
        </>
      )}
    </form>
  );
}
