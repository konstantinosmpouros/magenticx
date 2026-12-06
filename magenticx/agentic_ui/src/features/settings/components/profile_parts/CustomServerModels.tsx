import { useId, useState, type FormEvent } from "react";
import { Loader2, X } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Input } from "@/shared/ui/input";
import { formatContextWindow } from "@/shared/lib/providers";
import type { CustomServerModel, Provider } from "@/shared/lib/types";
import {
  CONTEXT_WINDOW_MAX,
  CONTEXT_WINDOW_MIN,
  contextSourceLabel,
  modelsNeedingContext,
  parseContextWindow,
} from "@/features/settings/lib/providerRows";

/** Known windows listed under the ones to fill in, at most this many (a big gateway lists hundreds). */
const KNOWN_SHOWN = 6;

/**
 * One model the server could not describe: its id, a text field for its
 * context window (numeric keyboard, no spinner) and Save. "128k" and
 * "131,072" are both understood.
 */
function ContextWindowField({
  model,
  busy,
  onSave,
}: {
  model: CustomServerModel;
  busy: boolean;
  onSave: (tokens: number) => Promise<boolean>;
}) {
  const id = useId();
  const [value, setValue] = useState("");
  const [invalid, setInvalid] = useState(false);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const tokens = parseContextWindow(value);
    if (tokens === null) {
      setInvalid(true);
      return;
    }
    if (await onSave(tokens)) setValue("");
  };
  return (
    <form
      onSubmit={(event) => void submit(event)}
      className="flex flex-wrap items-center gap-x-2 gap-y-1 py-1.5"
      aria-label={`Context window of ${model.id}`}
    >
      <label htmlFor={id} className="min-w-0 flex-1 basis-40 truncate font-mono text-xs text-foreground">
        {model.id}
      </label>
      <div className="flex shrink-0 items-center gap-1.5">
        <Input
          id={id}
          value={value}
          inputMode="numeric"
          autoComplete="off"
          placeholder="e.g. 128k"
          onChange={(event) => {
            setValue(event.target.value);
            if (invalid) setInvalid(false);
          }}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
          disabled={busy}
          className="h-8 w-28 rounded-lg px-2.5 text-xs tabular-nums aria-[invalid=true]:border-destructive"
        />
        <Button
          type="submit"
          size="sm"
          variant="outline"
          disabled={busy || !value.trim()}
          className="relative h-8 rounded-full px-3 text-xs after:absolute after:-inset-1.5 after:content-['']"
        >
          {busy ? <Loader2 className="animate-spin" aria-hidden /> : null}
          Save
        </Button>
      </div>
      {invalid ? (
        <p id={`${id}-error`} role="alert" className="w-full text-[11px] text-destructive">
          A whole number of tokens from {CONTEXT_WINDOW_MIN.toLocaleString("en-US")} to{" "}
          {CONTEXT_WINDOW_MAX.toLocaleString("en-US")} (or 128k, 1m).
        </p>
      ) : null}
    </form>
  );
}

/**
 * A custom server's models under its row (plan 47 §3.12): first the ones no
 * source describes — the server's `/models` gave no window and models.dev
 * has no match — each with a field for its context window, since a model
 * without one is never offered; then, quietly, the windows that are known and
 * where each came from. A window the user entered can be cleared.
 */
export function CustomServerModels({
  provider,
  isBusy,
  onSetContext,
}: {
  provider: Provider;
  isBusy: (model: string) => boolean;
  onSetContext: (model: string, contextWindow: number | null) => Promise<boolean>;
}) {
  const models = provider.serverModels ?? [];
  const missing = modelsNeedingContext(provider);
  const known = models.filter((model) => model.contextWindow !== null);
  const [showAll, setShowAll] = useState(false);
  const shown = showAll ? known : known.slice(0, KNOWN_SHOWN);

  if (models.length === 0) {
    return <p className="text-xs text-muted-foreground">The server listed no models at its last test.</p>;
  }
  return (
    <div className="space-y-3">
      {missing.length ? (
        <div>
          <p className="text-xs text-muted-foreground">
            Enter each model's context window to use it. Its model card or the server's start-up flags
            (<span className="font-mono">--max-model-len</span>) say what it is.
          </p>
          <div className="mt-1 divide-y divide-border/40">
            {missing.map((model) => (
              <ContextWindowField
                key={model.id}
                model={model}
                busy={isBusy(model.id)}
                onSave={(tokens) => onSetContext(model.id, tokens)}
              />
            ))}
          </div>
        </div>
      ) : null}
      {known.length ? (
        <ul aria-label="Models with a known context window" className="space-y-0.5">
          {shown.map((model) => (
            <li key={model.id} className="flex min-h-7 items-center gap-2 text-xs">
              <span className="min-w-0 flex-1 truncate font-mono text-foreground/85">{model.id}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">
                {formatContextWindow(model.contextWindow)}
                {model.contextSource ? ` · ${contextSourceLabel(model.contextSource)}` : ""}
              </span>
              {model.contextSource === "user" ? (
                <button
                  type="button"
                  onClick={() => void onSetContext(model.id, null)}
                  disabled={isBusy(model.id)}
                  aria-label={`Clear the context window of ${model.id}`}
                  className="relative grid h-6 w-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground focus-ring after:absolute after:-inset-2.5 after:content-[''] disabled:opacity-50"
                >
                  <X className="h-3 w-3" aria-hidden />
                </button>
              ) : null}
            </li>
          ))}
          {known.length > KNOWN_SHOWN ? (
            <li>
              <button
                type="button"
                onClick={() => setShowAll((all) => !all)}
                className="relative -ml-1 rounded-full px-1 py-0.5 text-xs font-medium text-primary hover:underline focus-ring after:absolute after:-inset-y-3 after:inset-x-0 after:content-['']"
              >
                {showAll ? "Show fewer" : `Show all ${known.length}`}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
    </div>
  );
}
