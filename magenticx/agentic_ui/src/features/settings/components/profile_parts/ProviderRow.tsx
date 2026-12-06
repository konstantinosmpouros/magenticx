import { Fragment, useId, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown, KeyRound, Loader2, MoreHorizontal, Pencil, Plug, Power, Trash2, type LucideIcon } from "lucide-react";

import { Button } from "@/shared/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import { StatusChip } from "@/shared/ui/status-chip";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { useTouchMenuTrigger } from "@/shared/hooks/useTouchMenuTrigger";
import { providerStateChip } from "@/shared/lib/providers";
import { cn } from "@/shared/lib/utils";
import type { Provider } from "@/shared/lib/types";
import type { SaveKeyOutcome } from "@/features/settings/hooks/useProviders";
import {
  modelsNeedingContext,
  providerFactsLine,
  providerRowActions,
  SWITCHABLE_PROVIDER_STATES,
  type ProviderRowAction,
} from "@/features/settings/lib/providerRows";
import { CustomServerModels } from "./CustomServerModels";
import { ProviderKeyForm } from "./ProviderKeyForm";
import { PREMIUM_MENU_CLASS } from "@/shared/ui/premium-modal-shell";

const MENU_ITEM = "min-h-9 gap-2.5 [@media(pointer:coarse)]:min-h-11";

const ACTION_ICONS: Record<ProviderRowAction["id"], LucideIcon> = {
  test: Plug,
  edit: Pencil,
  replace: KeyRound,
  remove: Trash2,
};

/** What opens under a row (the key form, a server's models): it fades in, indented under the name. */
function RowDrawer({ open, id, children }: { open: boolean; id?: string; children: ReactNode }) {
  const reduceMotion = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      {open ? (
        <motion.div
          id={id}
          initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, transition: { duration: 0.12 } }}
          transition={{ duration: 0.2, ease: "easeOut" }}
          className="pb-4 pl-[4.25rem] pr-5 max-[420px]:pl-4 max-[420px]:pr-4"
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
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
  const metaId = useId();
  const [menuOpen, setMenuOpen] = useState(false);
  const touchMenuTrigger = useTouchMenuTrigger();
  const chip = providerStateChip(provider);
  const { state } = provider;
  const switchable = SWITCHABLE_PROVIDER_STATES.has(state);
  const keyed = provider.needsKey;
  const actions = providerRowActions(provider);
  const onAction: Record<ProviderRowAction["id"], (() => void) | undefined> = {
    test: onTest,
    edit: onEdit,
    replace: onOpenForm,
    remove: onRemove,
  };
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
                data-tour={state === "not_configured" ? "provider-setup" : undefined}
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
            data-tour={state === "not_configured" ? "provider-setup" : undefined}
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
            <DropdownMenuContent align="end" className={`${PREMIUM_MENU_CLASS} z-[93] min-w-[13rem]`}>
              {actions.map((action) => {
                const Icon = ACTION_ICONS[action.id];
                const item = (
                  <DropdownMenuItem
                    key={action.id}
                    className={MENU_ITEM}
                    variant={action.id === "remove" ? "destructive" : "default"}
                    // Remove asks first, so it stays open to a row that is busy.
                    disabled={busy && action.id !== "remove"}
                    onSelect={onAction[action.id]}
                  >
                    <Icon aria-hidden />
                    {action.label}
                  </DropdownMenuItem>
                );
                // Remove sits apart, under a separator, after the rest.
                return action.id === "remove" && actions.length > 1 ? (
                  <Fragment key={action.id}>
                    <DropdownMenuSeparator />
                    {item}
                  </Fragment>
                ) : (
                  item
                );
              })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          // Keeps every row's switch in one column.
          <span className="w-9 shrink-0 [@media(pointer:coarse)]:w-11" aria-hidden />
        )}
      </div>
      <RowDrawer open={formOpen}>
        <ProviderKeyForm provider={provider} busy={busy} onSave={onSave} onCancel={onCloseForm} />
      </RowDrawer>
      <RowDrawer open={custom && modelsOpen && Boolean(onSetContext)} id={modelsId}>
        {onSetContext ? (
          <CustomServerModels
            provider={provider}
            isBusy={isContextBusy ?? (() => false)}
            onSetContext={onSetContext}
          />
        ) : null}
      </RowDrawer>
    </li>
  );
}
