/**
 * The Artifacts page's search and filters — one bar pinned to the top of the
 * page while the files scroll under it.
 *
 * - Search: "/" focuses it from anywhere on the page (the hint shows on a
 *   pointer device); Escape clears it, then leaves it.
 * - Filters: one filter icon (the same one as the Agents page and an agent's
 *   Tools and Approvals tabs), at every width, opening a menu with the origin
 *   (All / Attached / Made by agent) and the type; a dot marks it while a
 *   filter is on, and "Clear filters" puts both back to All.
 */
import { useEffect, useRef } from "react";
import { Check, ListFilter, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { ToolbarButton } from "@/shared/ui/toolbar-button";
import {
  KIND_FILTERS,
  TYPE_FILTERS,
  type KindFilter,
  type TypeFilter,
} from "@/features/artifacts/lib/fileFilters";

/** Typing in a field (or an editor) keeps "/" for itself. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

const CONTROL =
  "h-10 rounded-xl border border-border bg-background text-foreground transition-[background-color,border-color] duration-150 [@media(pointer:coarse)]:h-11";

export function ArtifactsToolbar({
  query,
  onQueryChange,
  kind,
  onKindChange,
  type,
  onTypeChange,
  onResetFilters,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  kind: KindFilter;
  onKindChange: (kind: KindFilter) => void;
  type: TypeFilter;
  onTypeChange: (type: TypeFilter) => void;
  /** Origin and type back to All (the search stays). */
  onResetFilters: () => void;
}) {
  const { t } = useTranslation("artifacts");
  const searchRef = useRef<HTMLInputElement | null>(null);
  const filtered = kind !== "all" || type !== "all";
  const kindOptions = KIND_FILTERS.map((option) => ({ id: option.id, label: t(option.labelKey) }));
  const typeOptions = TYPE_FILTERS.map((option) => ({ id: option.id, label: t(option.labelKey) }));
  const active = [
    kind !== "all" ? kindOptions.find((option) => option.id === kind)?.label : null,
    type !== "all" ? typeOptions.find((option) => option.id === type)?.label : null,
  ].filter((label): label is string => Boolean(label));
  const filterLabel = filtered ? t("filters.active", { filters: active.join(", ") }) : t("filters.button");

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  return (
    <div data-tour="artifacts-filter" className="flex items-center gap-1.5">
      <div className="group/search relative min-w-0 flex-1">
        <Search
          size={16}
          aria-hidden
          className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground transition-colors group-focus-within/search:text-primary"
        />
        <label htmlFor="artifacts-search" className="sr-only">
          {t("search.label")}
        </label>
        <input
          ref={searchRef}
          id="artifacts-search"
          type="search"
          value={query}
          onChange={(e) => onQueryChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            // Clear first, leave second — and never let Escape reach the
            // page's own handlers (closing a panel) while it has work here.
            e.stopPropagation();
            if (query) onQueryChange("");
            else e.currentTarget.blur();
          }}
          placeholder={t("search.label")}
          maxLength={200}
          className={cn(
            CONTROL,
            "w-full pl-9 pr-11 text-[15px] placeholder:text-muted-foreground focus-visible:border-primary/55 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-primary/15 md:text-sm [&::-webkit-search-cancel-button]:hidden",
          )}
        />
        {query ? (
          <button
            type="button"
            onClick={() => {
              onQueryChange("");
              searchRef.current?.focus();
            }}
            aria-label={t("search.clear")}
            className="absolute right-1 top-1/2 grid h-8 w-8 -translate-y-1/2 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring after:absolute after:-inset-1.5 after:content-['']"
          >
            <X size={14} aria-hidden />
          </button>
        ) : (
          <kbd
            aria-hidden
            className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-[5px] border border-border px-1.5 py-px font-mono text-[11px] text-muted-foreground [@media(hover:hover)]:inline-block"
          >
            /
          </kbd>
        )}
      </div>

      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolbarButton label={filterLabel} marked={filtered} className="h-10 w-10">
            <ListFilter className="h-[17px] w-[17px]" aria-hidden />
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52 rounded-xl p-1" onCloseAutoFocus={(event) => event.preventDefault()}>
          <FilterGroup label={t("filters.show")} options={kindOptions} value={kind} onChange={onKindChange} />
          <DropdownMenuSeparator />
          <FilterGroup label={t("filters.typeHeading")} options={typeOptions} value={type} onChange={onTypeChange} />
          {filtered ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onResetFilters} className="rounded-lg px-2.5 py-2 text-[13px] text-muted-foreground">
                {t("filters.clear")}
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

/** One labelled group of the filter menu: pick one, a check on the current one. */
function FilterGroup<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: { id: T; label: string }[];
  value: T;
  onChange: (value: T) => void;
}) {
  return (
    <>
      <DropdownMenuLabel className="px-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
        {label}
      </DropdownMenuLabel>
      {options.map((option) => {
        const on = value === option.id;
        return (
          <DropdownMenuItem
            key={option.id}
            role="menuitemradio"
            aria-checked={on}
            onSelect={() => onChange(option.id)}
            className={cn("gap-2.5 rounded-lg px-2.5 py-2 text-[13px]", on && "font-medium text-foreground")}
          >
            <span className="flex-1">{option.label}</span>
            <Check className={cn("text-primary", on ? "opacity-100" : "opacity-0")} aria-hidden />
          </DropdownMenuItem>
        );
      })}
    </>
  );
}
