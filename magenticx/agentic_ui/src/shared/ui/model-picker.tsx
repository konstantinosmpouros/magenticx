import * as React from "react";
import { Brain, Check, ChevronsUpDown, KeySquare, ListFilter, Loader2, RotateCw } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useFormatters } from "@/shared/hooks/useFormatters";

import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/shared/ui/command";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { ProviderLogo } from "@/shared/ui/provider-logo";
import { StatusChip } from "@/shared/ui/status-chip";
import { PROVIDERS_TAB, requestOpenSettings } from "@/shared/lib/consts";
import {
  formatContextWindow,
  modelName,
  modelProviderName,
  providerName,
  providerOfSpec,
  specStatus,
} from "@/shared/lib/providers";
import { cn } from "@/shared/lib/utils";
import type { ModelPickerGroup, Provider } from "@/shared/lib/types";

/**
 * The one model picker (plan 47 §3.3, "the picker rule"): only models of the
 * user's active providers, grouped by provider, each with its context window
 * and whether it reasons (an embedding model: its vector length). A shadcn
 * Popover + Command (searchable, keyboard driven), never a native select. Used
 * by the agent builder, the agent page's model choice, a workflow's LLM step
 * and the search model in Settings → Personalization.
 *
 * A saved choice whose provider is no longer active stays shown and selected,
 * with the chip that says why it cannot run ("Needs OpenAI · off"): the user
 * decides what replaces it, nothing is swapped quietly. With no active
 * provider at all, the list says so and links to Settings → Providers.
 */

/** Radix and cmdk reject "", so "inherit the model above" is this value inside the picker only. */
const INHERIT = "__inherit__";

export type ModelPickerProps = {
  id?: string;
  /** A model spec, or "" to inherit (only with `inheritLabel`) / nothing chosen. */
  value: string;
  groups: readonly ModelPickerGroup[];
  /** The provider list, for the name and state of a saved model that is no longer offered. */
  providers?: readonly Provider[];
  onChange: (spec: string) => void;
  /** Offer "inherit" ("Same as above"): the label of what it would inherit. */
  inheritLabel?: string;
  /** Offer "Default" (a platform agent's slot): the default model's label. */
  defaultLabel?: string;
  /** The default model's spec, for its provider's logo on the trigger. */
  defaultSpec?: string | null;
  loading?: boolean;
  /** The list could not be read: shown in the menu with Try again. */
  error?: string | null;
  onRetry?: () => void;
  placeholder?: string;
  invalid?: boolean;
  disabled?: boolean;
  "aria-label"?: string;
  "aria-describedby"?: string;
  /** `field`: a full-width form control. `compact`: a quiet pill (a workflow step's header). */
  variant?: "field" | "compact";
  className?: string;
  /**
   * Classes for the menus it opens (they portal to <body>): `dark` inside the
   * Settings shell, which is dark in every theme.
   */
  menuClassName?: string;
};

export function ModelPicker({
  id,
  value,
  groups,
  providers = [],
  onChange,
  inheritLabel,
  defaultLabel,
  defaultSpec = null,
  loading = false,
  error = null,
  onRetry,
  placeholder: placeholderProp,
  invalid,
  disabled,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
  variant = "field",
  className,
  menuClassName,
}: ModelPickerProps) {
  const { t } = useTranslation("common");
  const format = useFormatters();
  const placeholder = placeholderProp ?? t("modelPicker.placeholder");
  const [open, setOpen] = React.useState(false);
  // The provider filter in the search bar: "" = every provider.
  const [onlyProvider, setOnlyProvider] = React.useState("");
  const shownGroups = onlyProvider ? groups.filter((group) => group.id === onlyProvider) : groups;
  const status = value && !loading ? specStatus(value, groups, providers) : null;
  // The chip's text from the reason, in the language on screen (the lib's label is English).
  const statusProvider = status?.provider
    ? providerName(providers.length ? providers : groups, status.provider)
    : t("modelPicker.status.aProvider");
  const statusLabel = !status
    ? ""
    : status.reason === "provider_broken"
      ? t("modelPicker.status.keyRejected", { provider: statusProvider })
      : status.reason === "model_unavailable"
        ? t("modelPicker.status.unavailable")
        : t("modelPicker.status.off", { provider: statusProvider });
  const inherits = !value && (inheritLabel !== undefined || defaultLabel !== undefined);
  const shown = value
    ? modelName(groups, value)
    : inheritLabel !== undefined
      ? t("modelPicker.sameAsAboveValue", { model: inheritLabel })
      : defaultLabel !== undefined
        ? t("modelPicker.defaultValue", { model: defaultLabel })
        : "";
  const providerLabel = value ? modelProviderName(groups, providers, value) : "";
  // The mark of what the trigger shows: the picked model's provider, or the default's.
  const logoSpec = value || (inheritLabel === undefined ? defaultSpec : null);
  const logoProvider = logoSpec ? providerOfSpec(logoSpec) : null;
  const empty = !loading && !error && groups.length === 0;

  const pick = (spec: string) => {
    setOpen(false);
    setOnlyProvider("");
    onChange(spec === INHERIT ? "" : spec);
  };

  const compact = variant === "compact";

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setOnlyProvider("");
      }}
    >
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-label={ariaLabel}
          aria-describedby={describedBy}
          aria-invalid={invalid || Boolean(status) || undefined}
          disabled={disabled}
          className={cn(
            compact
              ? "relative inline-flex h-6 min-w-0 max-w-[13rem] items-center gap-1.5 rounded-md bg-muted/60 pl-1 pr-1.5 text-[11px] font-medium text-muted-foreground transition-colors after:absolute after:-inset-2.5 after:content-[''] hover:bg-muted hover:text-foreground focus-ring aria-[invalid=true]:text-destructive"
              : "flex min-h-10 w-full min-w-0 items-center gap-2.5 rounded-xl border border-border/70 bg-background/70 px-3 py-1.5 text-left text-sm text-foreground transition-[border-color,box-shadow] hover:border-foreground/25 focus-ring data-[state=open]:border-primary/50 aria-[invalid=true]:border-destructive/60 [@media(pointer:coarse)]:min-h-11",
            "disabled:cursor-not-allowed disabled:opacity-60",
            className,
          )}
        >
          {logoProvider ? <ProviderLogo providerId={logoProvider} size={compact ? "xs" : "sm"} /> : null}
          {compact ? (
            <span className="truncate">{shown || placeholder}</span>
          ) : (
            <span className="flex min-w-0 flex-1 items-baseline gap-1.5">
              <span className={cn("truncate font-medium", !shown && "font-normal text-muted-foreground")}>
                {shown || (loading ? t("modelPicker.loading") : placeholder)}
              </span>
              {providerLabel && !inherits && !status ? (
                <span className="shrink-0 text-xs text-muted-foreground">{providerLabel}</span>
              ) : null}
            </span>
          )}
          {status && !compact ? (
            <StatusChip tone="destructive" label={statusLabel} className="max-[480px]:hidden" />
          ) : null}
          {loading ? (
            <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin opacity-60" aria-hidden />
          ) : (
            <ChevronsUpDown className={cn("shrink-0 opacity-60", compact ? "h-3 w-3" : "h-4 w-4")} aria-hidden />
          )}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={12}
        className={cn(
          "z-[93] w-[min(24rem,calc(100vw-2rem))] min-w-[var(--radix-popover-trigger-width)] overflow-hidden p-0",
          menuClassName,
        )}
      >
        <Command className="bg-popover">
          {groups.length > 0 ? (
            <CommandInput
              placeholder={t("modelPicker.search")}
              trailing={
                // Narrow to one provider from a small panel, the same filter icon as the
                // app's other lists; it scales to any number of providers (typing a
                // provider's name works too: every option's search text carries it).
                groups.length > 1 ? (
                  <DropdownMenu modal={false}>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label={
                          onlyProvider
                            ? t("modelPicker.filteredBy", {
                                provider: groups.find((group) => group.id === onlyProvider)?.name ?? onlyProvider,
                              })
                            : t("modelPicker.filterByProvider")
                        }
                        className={cn(
                          "relative -mr-1 ml-1 inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors after:absolute after:-inset-2 after:content-[''] hover:bg-muted hover:text-foreground focus-ring data-[state=open]:bg-muted data-[state=open]:text-foreground",
                          onlyProvider && "text-foreground",
                        )}
                      >
                        <ListFilter className="size-4" aria-hidden />
                        {onlyProvider ? (
                          <span aria-hidden className="absolute right-1 top-1 size-1.5 rounded-full bg-primary ring-2 ring-popover" />
                        ) : null}
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="end"
                      className={cn("z-[94] max-h-72 w-52 overflow-y-auto rounded-xl p-1", menuClassName)}
                      onCloseAutoFocus={(event) => event.preventDefault()}
                    >
                      <DropdownMenuLabel className="px-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                        {t("modelPicker.provider")}
                      </DropdownMenuLabel>
                      {[{ id: "", name: t("modelPicker.allProviders"), models: [] as readonly unknown[] }, ...groups].map((group) => {
                        const on = onlyProvider === group.id;
                        return (
                          <DropdownMenuItem
                            key={group.id || "all"}
                            role="menuitemradio"
                            aria-checked={on}
                            onSelect={() => setOnlyProvider(group.id)}
                            className={cn("gap-2 rounded-lg px-2.5 py-1.5 text-[13px]", on && "font-medium text-foreground")}
                          >
                            {group.id ? <ProviderLogo providerId={group.id} size="xs" /> : null}
                            <span className="min-w-0 flex-1 truncate">{group.name || group.id}</span>
                            <span className="text-xs tabular-nums text-muted-foreground">
                              {group.id ? group.models.length : groups.reduce((n, g) => n + g.models.length, 0)}
                            </span>
                            <Check className={cn("text-primary", on ? "opacity-100" : "opacity-0")} aria-hidden />
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : null
              }
            />
          ) : null}
          <CommandList className="max-h-[min(22rem,50vh)]">
            {error ? (
              <div className="space-y-3 px-4 py-5 text-center">
                <p className="text-sm text-muted-foreground">{error}</p>
                {onRetry ? (
                  <button
                    type="button"
                    onClick={onRetry}
                    className="inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/10 focus-ring"
                  >
                    <RotateCw className="h-3.5 w-3.5" aria-hidden /> {t("actions.retry")}
                  </button>
                ) : null}
              </div>
            ) : empty ? (
              <div className="space-y-3 px-4 py-6 text-center">
                <span className="mx-auto flex h-9 w-9 items-center justify-center rounded-xl bg-primary/10 text-primary">
                  <KeySquare className="h-4 w-4" aria-hidden />
                </span>
                <p className="text-sm font-medium text-foreground">{t("modelPicker.emptyTitle")}</p>
                <p className="text-xs text-muted-foreground">{t("modelPicker.emptyBody")}</p>
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    requestOpenSettings(PROVIDERS_TAB);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-full bg-primary px-3.5 py-1.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-ring"
                >
                  {t("modelPicker.openProviders")}
                </button>
              </div>
            ) : (
              <>
                <CommandEmpty>{t("modelPicker.noMatch")}</CommandEmpty>
                {inheritLabel !== undefined || defaultLabel !== undefined ? (
                  <>
                    <CommandGroup>
                      <CommandItem
                        value={`${INHERIT} ${inheritLabel ?? ""} ${defaultLabel ?? ""} default same`}
                        onSelect={() => pick(INHERIT)}
                        className="gap-2.5 rounded-lg px-2 py-1.5"
                      >
                        {inheritLabel === undefined && defaultSpec ? (
                          <ProviderLogo
                            providerId={providerOfSpec(defaultSpec)}
                            size="sm"
                            className="[&_svg]:!size-3.5"
                          />
                        ) : null}
                        <span className="shrink-0 font-medium">
                          {inheritLabel !== undefined ? t("modelPicker.sameAsAbove") : t("modelPicker.default")}
                        </span>
                        <span className="ml-auto min-w-0 truncate pl-2 text-right text-xs text-muted-foreground">
                          {inheritLabel ?? defaultLabel}
                        </span>
                        <Check className={cn("text-primary", !value ? "opacity-100" : "opacity-0")} aria-hidden />
                      </CommandItem>
                    </CommandGroup>
                    <CommandSeparator />
                  </>
                ) : null}
                {shownGroups.map((group) => (
                  <CommandGroup
                    key={group.id}
                    heading={
                      <span className="flex items-center gap-1.5">
                        <ProviderLogo providerId={group.id} size="xs" />
                        {group.name || group.id}
                      </span>
                    }
                  >
                    {group.models.map((model) => {
                      // Compact: one line, the name first and never cut (it wraps if it
                      // must); the facts shrink to "922K" and a reasoning mark.
                      const context = formatContextWindow(model.contextWindow ?? null);
                      return (
                        <CommandItem
                          key={model.spec}
                          value={`${model.name} ${model.spec} ${group.name}`}
                          onSelect={() => pick(model.spec)}
                          className="gap-2 rounded-lg px-2 py-1"
                        >
                          <ProviderLogo providerId={group.id} size="sm" className="[&_svg]:!size-3.5" />
                          <span className="min-w-0 flex-1 break-words text-[13px] font-medium leading-tight">{model.name}</span>
                          <span className="flex shrink-0 items-center gap-1 text-[11px] tabular-nums text-muted-foreground">
                            {context?.replace(/ context$/, "")}
                            {model.dimensions
                              ? t("modelPicker.dimensions", { count: model.dimensions, value: format.number(model.dimensions) })
                              : null}
                            {model.reasoning ? (
                              <Brain className="!size-3" aria-label={t("modelPicker.reasoning")} />
                            ) : null}
                          </span>
                          <Check
                            className={cn("text-primary", value === model.spec ? "opacity-100" : "opacity-0")}
                            aria-hidden
                          />
                        </CommandItem>
                      );
                    })}
                  </CommandGroup>
                ))}
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
