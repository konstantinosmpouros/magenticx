import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown, KeyRound, Loader2, MoreHorizontal, Pencil, Plug, Power, Trash2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Input } from "@/shared/ui/input";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import { StatusChip } from "@/shared/ui/status-chip";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { providerStateChip, WORKSPACE_ID_PATTERN, WORKSPACE_PROVIDER_ID } from "@/shared/lib/providers";
import { cn } from "@/shared/lib/utils";
import type { Provider } from "@/shared/lib/types";
import type { SaveKeyOutcome } from "@/features/settings/hooks/useProviders";
import {
  modelsNeedingContext,
  providerFactsLine,
  providerRowActions,
  SWITCHABLE_PROVIDER_STATES,
} from "@/features/settings/lib/providerRows";
import { CustomServerModels } from "./CustomServerModels";

const MENU_ITEM = "min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11";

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
function KeyForm({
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
      // An API key, not the user's password: managers should neither offer nor keep it.
      autoComplete="new-password"
      autoCapitalize="off"
      autoCorrect="off"
      spellCheck={false}
      data-1p-ignore=""
      data-lpignore="true"
      data-bwignore=""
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
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            data-1p-ignore=""
            data-lpignore="true"
            data-bwignore=""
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

/**
 * One provider in Settings → Providers, in the anatomy of an MCP
 * server's row on the Plugins page: the provider's logo on its plate, its
 * name and state chip, one line of facts (models found, when it was tested,
 * the key's hint inside the fresh-sign-in window); on the right the one
 * action its state needs (Set up, Replace key), the on/off switch, and a ⋯
 * menu with the rest (Test connection, Replace key, Remove). Only the actions
 * a state allows are offered (plan 47 §3.2; `providerRowActions`).
 *
 * A custom server (plan 47 §3.12) wears the same anatomy: the neutral server
 * plate, its address first in the facts line, Edit in the ⋯ menu, and — when
 * the server listed models without a known context window — a line saying how
 * many, which opens the models under the row to enter them.
 */
export function ProviderRow({
  provider,
  busy,
  formOpen,
  onOpenForm,
  onCloseForm,
  onSave,
  onTest,
  onToggle,
  onRemove,
  onEdit,
  onSetContext,
  isContextBusy,
}: {
  provider: Provider;
  busy: boolean;
  formOpen: boolean;
  onOpenForm: () => void;
  onCloseForm: () => void;
  onSave: (apiKey: string, workspaceId?: string | null) => Promise<SaveKeyOutcome>;
  onTest: () => void;
  onToggle: (enabled: boolean) => void;
  onRemove: () => void;
  /** A custom server's Edit (name, address). */
  onEdit?: () => void;
  /** A custom server's context window for one of its models (null clears the user's value). */
  onSetContext?: (model: string, contextWindow: number | null) => Promise<boolean>;
  isContextBusy?: (model: string) => boolean;
}) {
  const reduceMotion = useReducedMotion();
  const metaId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const chip = providerStateChip(provider);
  const { state } = provider;
  const switchable = SWITCHABLE_PROVIDER_STATES.has(state);
  const keyed = provider.needsKey;
  const actions = providerRowActions(provider);
  const custom = provider.kind === "custom";
  const modelsId = useId();
  const [modelsOpen, setModelsOpen] = useState(false);
  const missing = custom ? modelsNeedingContext(provider).length : 0;
  const listed = provider.serverModels?.length ?? 0;
  // The one action a state cannot do without sits on the row; the rest are in ⋯.
  const primary =
    state === "not_configured"
      ? { label: "Set up", onClick: keyed ? onOpenForm : onTest }
      : state === "broken"
        ? keyed
          ? { label: "Replace key", onClick: onOpenForm }
          : custom
            ? { label: "Add key", onClick: onOpenForm }
            : null
        : null;

  return (
    <li
      data-provider={provider.id}
      className="group/row transition-colors duration-150 ease-out hover:bg-[hsl(var(--hover-surface))] focus-within:bg-[hsl(var(--hover-surface))]"
    >
      <div className="flex items-center gap-1.5 py-1.5 pl-2 pr-3 max-[420px]:pr-2">
        <div className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 max-[420px]:px-2">
          <ProviderLogo providerId={provider.id} />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 items-center gap-2">
              {/* The name keeps its room; the chip gives way first on a phone. */}
              <span
                className={cn(
                  "text-sm font-semibold text-foreground",
                  // A user's own name can be long (48 characters): it truncates past
                  // a share of the line, and the chip gives way before it does.
                  custom ? "max-w-[60%] shrink-0 truncate" : "shrink-0",
                )}
              >
                {provider.name || provider.id}
              </span>
              <StatusChip
                tone={chip.tone}
                label={chip.label}
                icon={state === "inactive" ? Power : undefined}
                className="min-w-0"
              />
            </div>
            <p id={metaId} className="mt-1 truncate text-xs tabular-nums text-muted-foreground">
              {provider.kind === "endpoint" ? "Endpoint · " : ""}
              {providerFactsLine(provider)}
            </p>
            {custom && listed > 0 && state !== "broken" ? (
              <button
                type="button"
                onClick={() => setModelsOpen((open) => !open)}
                aria-expanded={modelsOpen}
                aria-controls={modelsId}
                className={cn(
                  "relative -ml-1.5 mt-1 inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full px-1.5 py-0.5 text-left text-xs font-medium transition-colors focus-ring after:absolute after:-inset-y-2.5 after:inset-x-0 after:content-['']",
                  missing
                    ? "text-warning hover:bg-warning/10"
                    : "text-muted-foreground hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground",
                )}
              >
                <span className="max-[480px]:hidden">
                  {missing
                    ? `${missing} model${missing === 1 ? " needs" : "s need"} a context window`
                    : `Context windows of ${listed} model${listed === 1 ? "" : "s"}`}
                </span>
                {/* A phone's line is short: the same, in fewer words. */}
                <span className="min-[481px]:hidden">
                  {missing ? `${missing} need${missing === 1 ? "s" : ""} a context window` : "Context windows"}
                </span>
                <ChevronDown
                  className={cn("h-3.5 w-3.5 transition-transform duration-200", modelsOpen && "rotate-180")}
                  aria-hidden
                />
              </button>
            ) : null}
            {primary && !formOpen ? (
              // A phone has no room beside the name: the action moves under the facts.
              <button
                type="button"
                onClick={primary.onClick}
                disabled={busy}
                className={cn(
                  "relative -ml-2 mt-1 inline-flex items-center gap-1.5 rounded-full px-2 py-1 text-xs font-medium transition-colors focus-ring after:absolute after:-inset-y-2.5 after:inset-x-0 after:content-[''] min-[481px]:hidden",
                  state === "broken" ? "text-destructive hover:bg-destructive/10" : "text-primary hover:bg-primary/10",
                )}
              >
                <KeyRound className="h-3.5 w-3.5" aria-hidden /> {primary.label}
              </button>
            ) : null}
          </div>
        </div>

        {busy && !formOpen ? (
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label="Working" />
        ) : null}
        {primary && !formOpen ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={primary.onClick}
            disabled={busy}
            className={cn(
              "h-8 shrink-0 rounded-full px-3 text-xs max-[480px]:hidden",
              state === "broken" &&
                "border-destructive/50 text-destructive hover:bg-destructive/10 hover:text-destructive",
            )}
          >
            <KeyRound aria-hidden /> {primary.label}
          </Button>
        ) : null}
        {switchable ? (
          <span className="px-1.5">
            <ToggleSwitch
              size="sm"
              checked={state === "active"}
              disabled={busy}
              onToggle={() => onToggle(state !== "active")}
              label={`Use ${provider.name}`}
              describedBy={metaId}
            />
          </span>
        ) : null}

        {actions.length ? (
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setMenuOpen((open) => !open))}>
              <button
                type="button"
                aria-label={`More for ${provider.name}`}
                className={cn(
                  "grid h-9 w-9 flex-shrink-0 place-items-center rounded-[10px] text-muted-foreground transition-[background-color,color,opacity,transform] duration-150 ease-out focus-ring active:scale-[0.94] [@media(pointer:coarse)]:size-11",
                  "hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground data-[state=open]:bg-[hsl(var(--hover-surface-strong))] data-[state=open]:text-foreground",
                  "[@media(hover:hover)]:opacity-60 [@media(hover:hover)]:group-hover/row:opacity-100 [@media(hover:hover)]:group-focus-within/row:opacity-100 data-[state=open]:opacity-100",
                )}
              >
                <MoreHorizontal size={18} aria-hidden />
              </button>
            </DropdownMenuTrigger>
            {/* `dark` and above the panel: the Settings shell is dark in every
                theme and sits over the page, and the menu portals out of it. */}
            <DropdownMenuContent align="end" className="dark z-[93] min-w-[13rem]">
              {actions
                .filter((action) => action.id !== "remove")
                .map((action) => (
                  <DropdownMenuItem
                    key={action.id}
                    className={MENU_ITEM}
                    disabled={busy}
                    onSelect={action.id === "test" ? onTest : action.id === "edit" ? onEdit : onOpenForm}
                  >
                    {action.id === "test" ? (
                      <Plug aria-hidden />
                    ) : action.id === "edit" ? (
                      <Pencil aria-hidden />
                    ) : (
                      <KeyRound aria-hidden />
                    )}
                    {action.id === "test" ? "Test connection" : action.label}
                  </DropdownMenuItem>
                ))}
              {actions.some((action) => action.id === "remove") ? (
                <>
                  {actions.length > 1 ? <DropdownMenuSeparator /> : null}
                  <DropdownMenuItem variant="destructive" className={MENU_ITEM} onSelect={onRemove}>
                    <Trash2 aria-hidden />
                    Remove
                  </DropdownMenuItem>
                </>
              ) : null}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          // Keeps every row's switch in one column.
          <span className="w-9 shrink-0 [@media(pointer:coarse)]:w-11" aria-hidden />
        )}
      </div>
      <AnimatePresence initial={false}>
        {formOpen ? (
          <motion.div
            key="form"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="pb-4 pl-[4.25rem] pr-5 max-[420px]:pl-4 max-[420px]:pr-4"
          >
            <KeyForm provider={provider} busy={busy} onSave={onSave} onCancel={onCloseForm} />
          </motion.div>
        ) : null}
      </AnimatePresence>
      <AnimatePresence initial={false}>
        {custom && modelsOpen && onSetContext ? (
          <motion.div
            key="models"
            id={modelsId}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, transition: { duration: 0.12 } }}
            transition={{ duration: 0.2, ease: "easeOut" }}
            className="pb-4 pl-[4.25rem] pr-5 max-[420px]:pl-4 max-[420px]:pr-4"
          >
            <CustomServerModels
              provider={provider}
              isBusy={isContextBusy ?? (() => false)}
              onSetContext={onSetContext}
            />
          </motion.div>
        ) : null}
      </AnimatePresence>
    </li>
  );
}
