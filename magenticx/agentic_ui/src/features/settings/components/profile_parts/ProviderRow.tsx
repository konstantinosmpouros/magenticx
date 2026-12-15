import { Fragment, useId, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ChevronDown, KeyRound, Loader2, MoreHorizontal, Pencil, Plug, Trash2, type LucideIcon } from "lucide-react";
import { useTranslation } from "react-i18next";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { ProviderLogo } from "@/shared/ui/provider-logo";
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
  providerRowMeta,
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

/** What opens under a row (a server's models): it fades in, indented under the name. */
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
          className="pb-4 pl-14 pr-5 max-[420px]:pl-4 max-[420px]:pr-4"
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}

/**
 * One provider in Settings → Providers, kept minimal: the logo, the name and
 * one short muted word for its state (the key's tail, a model count, "Off"…;
 * the full facts line is the word's tooltip); on the right the one action its
 * state needs (Connect, Replace key), the on/off switch, and a ⋯ menu with the
 * rest (Test connection, Replace key, Remove). Only the actions a state allows
 * are offered (plan 47 §3.2; `providerRowActions`).
 *
 * Connect and Replace key turn the row itself into the key field (Save inside,
 * ✕ to cancel): nothing opens below, so the list does not move.
 *
 * A custom server (plan 47 §3.12) wears the same anatomy: the neutral server
 * plate, its address as the muted word, Edit in the ⋯ menu, and — when the
 * server listed models without a known context window — a line saying how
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
  const { t } = useTranslation("settings");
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
  const meta = providerRowMeta(provider);
  // The one action a state cannot do without sits on the row; the rest are in ⋯.
  const primary =
    state === "not_configured"
      ? { label: t("providers.connect"), onClick: keyed ? onOpenForm : onTest }
      : state === "broken"
        ? keyed
          ? { label: t("providers.actions.replaceKey"), onClick: onOpenForm }
          : custom
            ? { label: t("providers.actions.addKey"), onClick: onOpenForm }
            : null
        : null;

  return (
    <li
      data-provider={provider.id}
      className="group/row transition-colors duration-150 ease-out hover:bg-[hsl(var(--hover-surface))] focus-within:bg-[hsl(var(--hover-surface))]"
    >
      <div
        className={cn(
          "flex min-h-[3.25rem] items-center gap-3 py-2 pl-4 pr-2.5",
          // A phone has no room beside the name: the key field takes its own line.
          formOpen && "items-start max-[480px]:flex-wrap",
        )}
      >
        <div className={cn("flex min-w-0 items-center gap-3", formOpen ? "h-9 w-36 shrink-0 max-[480px]:w-full" : "flex-1")}>
          <ProviderLogo providerId={provider.id} size="row" />
          <span
            className={cn(
              "text-[13.5px] font-medium text-foreground",
              custom || formOpen ? "min-w-0 truncate" : "shrink-0",
            )}
          >
            {provider.name || provider.id}
          </span>
          {formOpen ? null : (
            <span
              id={metaId}
              title={state === "not_configured" ? undefined : providerFactsLine(provider)}
              className={cn(
                "flex min-w-0 items-center gap-1.5 truncate text-xs tabular-nums",
                state === "broken" ? "text-destructive" : "text-muted-foreground/80",
              )}
            >
              {state === "active" ? (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden />
              ) : null}
              {/* The state's word stays for assistive tech when the row shows less. */}
              {meta.word ? <span className="truncate">{meta.word}</span> : null}
              {meta.srOnly ? <span className="sr-only">{chip.label}</span> : null}
              {meta.detail ? <span className={cn("truncate", meta.mono && "font-mono")}>{meta.detail}</span> : null}
            </span>
          )}
        </div>

        {formOpen ? (
          <ProviderKeyForm provider={provider} busy={busy} onSave={onSave} onCancel={onCloseForm} />
        ) : (
          <>
            {custom && listed > 0 && state !== "broken" ? (
              <button
                type="button"
                onClick={() => setModelsOpen((open) => !open)}
                aria-expanded={modelsOpen}
                aria-controls={modelsId}
                className={cn(
                  "relative inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-1 text-xs font-medium transition-colors focus-ring after:absolute after:-inset-y-2 after:inset-x-0 after:content-['']",
                  missing
                    ? "text-warning hover:bg-warning/10"
                    : "text-muted-foreground hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground",
                )}
              >
                <span className="max-[480px]:hidden">
                  {missing
                    ? t("providers.contextMissing", { count: missing })
                    : t("providers.contextOf", { count: listed })}
                </span>
                {/* A phone's line is short: the same, in fewer words. */}
                <span className="min-[481px]:hidden">
                  {missing ? t("providers.contextMissingShort", { count: missing }) : t("providers.contextWindows")}
                </span>
                <ChevronDown
                  className={cn("h-3.5 w-3.5 transition-transform duration-200", modelsOpen && "rotate-180")}
                  aria-hidden
                />
              </button>
            ) : null}
            {busy ? <Loader2 className="h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-label={t("providers.working")} /> : null}
            {primary ? (
              <button
                type="button"
                data-tour={state === "not_configured" ? "provider-setup" : undefined}
                onClick={primary.onClick}
                disabled={busy}
                className={cn(
                  "relative h-7 shrink-0 rounded-full px-3 text-xs font-medium transition-colors focus-ring disabled:opacity-50 after:absolute after:-inset-y-2 after:-inset-x-1 after:content-['']",
                  state === "broken"
                    ? "bg-destructive/10 text-destructive hover:bg-destructive/15"
                    : "bg-[hsl(var(--hover-surface-strong))] text-foreground/90 hover:bg-foreground/10",
                )}
              >
                {primary.label}
              </button>
            ) : null}
          </>
        )}
        {!formOpen && switchable ? (
          <span className="px-1.5">
            <ToggleSwitch
              size="sm"
              checked={state === "active"}
              disabled={busy}
              onToggle={() => onToggle(state !== "active")}
              label={t("providers.use", { name: provider.name })}
              describedBy={metaId}
            />
          </span>
        ) : null}

        {formOpen ? null : actions.length ? (
          <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
            <DropdownMenuTrigger asChild {...touchMenuTrigger(() => setMenuOpen((open) => !open))}>
              <button
                type="button"
                aria-label={t("providers.more", { name: provider.name })}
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
