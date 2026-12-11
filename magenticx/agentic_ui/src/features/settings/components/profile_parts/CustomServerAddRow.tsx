import { useEffect, useRef, useState, type FormEvent } from "react";
import { Loader2, Plus, Server, X } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { SECRET_INPUT_PROPS } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import type { CustomServerCreate } from "@/shared/lib/types";
import type { CustomServerField, CustomServerOutcome } from "@/features/settings/hooks/useCustomServers";
import { customServerUrlProblem, defaultServerName, isPlainHttp, SERVER_NAME_MAX, SERVER_URL_MAX } from "@/features/settings/lib/customServers";
import { ADD_LINK, PILL_FIELD, PILL_INPUT } from "@/features/settings/lib/inlineFields";

/**
 * "Add a custom server", the last row of the custom servers list: a button
 * that turns into the row's field like a provider's key does — the server's
 * https address with Save inside — and "+ API key" / "+ Name" for what only
 * some servers need. A server left unnamed takes its address's host as its
 * name (renamed later from ⋯ → Edit). The key is cleared from state the
 * moment the form is sent.
 */
export function CustomServerAddRow({
  busy,
  onCreate,
}: {
  busy: boolean;
  onCreate: (server: CustomServerCreate) => Promise<CustomServerOutcome>;
}) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <li>
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="flex min-h-[3.25rem] w-full items-center gap-3 py-2 pl-4 pr-2.5 text-left text-[13.5px] font-medium text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring"
        >
          <span className="grid h-7 w-7 place-items-center rounded-lg border border-dashed border-border" aria-hidden>
            <Plus className="h-3.5 w-3.5" />
          </span>
          Add a custom server
        </button>
      </li>
    );
  }
  return <AddForm busy={busy} onCreate={onCreate} onClose={() => setOpen(false)} />;
}

/** The open row: its own component, so its state (the typed key above all) goes when it closes. */
function AddForm({
  busy,
  onCreate,
  onClose,
}: {
  busy: boolean;
  onCreate: (server: CustomServerCreate) => Promise<CustomServerOutcome>;
  onClose: () => void;
}) {
  const [baseUrl, setBaseUrl] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [name, setName] = useState("");
  const [shown, setShown] = useState({ apiKey: false, name: false });
  const [error, setError] = useState<{ field: CustomServerField | null; message: string; said?: string | null } | null>(
    null,
  );
  const baseUrlRef = useRef<HTMLInputElement>(null);
  const apiKeyRef = useRef<HTMLInputElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const refs = { baseUrl: baseUrlRef, apiKey: apiKeyRef, name: nameRef };

  useEffect(() => {
    baseUrlRef.current?.focus();
  }, []);

  const show = (field: "apiKey" | "name") => {
    setShown((prev) => ({ ...prev, [field]: true }));
    requestAnimationFrame(() => refs[field].current?.focus());
  };
  const fail = (field: CustomServerField | null, message: string, said?: string | null) => {
    setError({ field, message, said });
    if (field) {
      if (field !== "baseUrl") setShown((prev) => ({ ...prev, [field]: true }));
      requestAnimationFrame(() => refs[field].current?.focus());
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const problem = customServerUrlProblem(baseUrl);
    if (problem) return fail("baseUrl", problem);
    const url = baseUrl.trim();
    const key = apiKey.trim();
    setError(null);
    // Cleared before the request goes: the key is never kept while it travels.
    setApiKey("");
    const outcome = await onCreate({
      name: name.trim() || defaultServerName(url),
      baseUrl: url,
      ...(key ? { apiKey: key } : {}),
    });
    if (outcome.kind === "saved") onClose();
    else if (outcome.kind === "invalid") fail(outcome.field, outcome.message, outcome.providerMessage);
  };

  const fieldClass = (field: CustomServerField, base: string) =>
    cn(PILL_FIELD, base, error?.field === field && "border-destructive");

  return (
    <li className="bg-[hsl(var(--hover-surface))]">
      <form
        onSubmit={(event) => void submit(event)}
        noValidate
        aria-label="Add a custom server"
        className="flex items-start gap-3 py-2 pl-4 pr-2.5 max-[480px]:flex-wrap"
      >
        <div className="flex h-9 w-36 shrink-0 items-center gap-3 max-[480px]:w-full">
          <span className="grid h-7 w-7 place-items-center rounded-lg bg-muted text-muted-foreground" aria-hidden>
            <Server className="h-3.5 w-3.5" />
          </span>
          <span className="truncate text-[13.5px] font-medium text-foreground">Custom server</span>
        </div>
        <div className="min-w-0 flex-1 space-y-1.5">
          <div className={fieldClass("baseUrl", "border-primary/70")}>
            <input
              ref={refs.baseUrl}
              type="url"
              inputMode="url"
              value={baseUrl}
              maxLength={SERVER_URL_MAX}
              onChange={(event) => {
                setBaseUrl(event.target.value);
                if (error?.field === "baseUrl") setError(null);
              }}
              aria-label="Base URL"
              placeholder="https://llm.example.com/v1"
              autoComplete="off"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={error?.field === "baseUrl" || undefined}
              disabled={busy}
              className={cn(PILL_INPUT, "font-mono")}
            />
            <Button type="submit" size="sm" disabled={busy || !baseUrl.trim()} className="h-7 shrink-0 rounded-full px-3.5 text-xs">
              {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
              {busy ? "Testing…" : "Save"}
            </Button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Cancel"
              className="relative grid h-7 w-7 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </div>

          {shown.apiKey ? (
            <div className={fieldClass("apiKey", "border-border pr-3.5")}>
              <input
                ref={refs.apiKey}
                type="password"
                value={apiKey}
                onChange={(event) => {
                  setApiKey(event.target.value);
                  if (error?.field === "apiKey") setError(null);
                }}
                aria-label="API key (optional)"
                placeholder="API key (optional)"
                aria-invalid={error?.field === "apiKey" || undefined}
                {...SECRET_INPUT_PROPS}
                disabled={busy}
                className={cn(PILL_INPUT, "font-mono")}
              />
            </div>
          ) : null}
          {shown.name ? (
            <div className={fieldClass("name", "border-border pr-3.5")}>
              <input
                ref={refs.name}
                value={name}
                maxLength={SERVER_NAME_MAX}
                onChange={(event) => {
                  setName(event.target.value);
                  if (error?.field === "name") setError(null);
                }}
                aria-label="Name (optional)"
                placeholder={baseUrl.trim() ? `Name (${defaultServerName(baseUrl.trim())})` : "Name (optional)"}
                autoComplete="off"
                aria-invalid={error?.field === "name" || undefined}
                disabled={busy}
                className={PILL_INPUT}
              />
            </div>
          ) : null}
          {shown.apiKey && shown.name ? null : (
            <div className="flex flex-wrap gap-x-1">
              {shown.apiKey ? null : (
                <button type="button" onClick={() => show("apiKey")} className={ADD_LINK}>
                  <Plus className="h-3 w-3" aria-hidden /> API key
                </button>
              )}
              {shown.name ? null : (
                <button type="button" onClick={() => show("name")} className={ADD_LINK}>
                  <Plus className="h-3 w-3" aria-hidden /> Name
                </button>
              )}
            </div>
          )}

          {error ? (
            <div role="alert" className="space-y-0.5 px-1 text-xs">
              <p className="text-destructive">{error.message}</p>
              {error.said ? (
                <p className="whitespace-pre-line break-words text-destructive/80">
                  {name.trim() || "The server"} says: “{error.said}”
                </p>
              ) : null}
            </div>
          ) : isPlainHttp(baseUrl) && apiKey.trim() ? (
            <p className="px-1 text-[11px] text-muted-foreground">
              Plain http: the key travels unencrypted · use https if the server has it
            </p>
          ) : (
            <p className="px-1 text-[11px] text-muted-foreground">
              Any OpenAI-compatible server, http or https · a key asks you to confirm with Microsoft
            </p>
          )}
        </div>
      </form>
    </li>
  );
}
