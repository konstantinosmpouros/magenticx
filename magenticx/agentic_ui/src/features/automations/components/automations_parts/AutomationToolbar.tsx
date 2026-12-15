import * as React from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowUpDown, Check, ListFilter, Search, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AutomationSort, AutomationStatusFilter } from "@/shared/lib/types";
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
import { DEFAULT_SORT, SORT_OPTIONS, STATUS_FILTERS } from "@/features/automations/lib/filters";

/**
 * The Automations page's tools, right of its tabs: search (an icon that
 * opens into a field; Esc or × closes it and clears the query), the status
 * filter (Schedules only: a menu of the statuses with their dot and count; a
 * dot on the icon while one is on) and the sort (Next run / Newest / Name).
 * The tab's New action lives in the page header.
 */
export function AutomationToolbar({
  searchLabel,
  query,
  onQueryChange,
  filter,
  onFilterChange,
  counts,
  sort,
  onSortChange,
}: {
  /** "Search schedules" / "Search workflows": the field's placeholder and name. */
  searchLabel: string;
  query: string;
  onQueryChange: (query: string) => void;
  /** The status filter; no filter menu without it (the Workflows area). */
  filter?: AutomationStatusFilter;
  onFilterChange?: (filter: AutomationStatusFilter) => void;
  counts?: Record<AutomationStatusFilter, number>;
  sort: AutomationSort;
  onSortChange: (sort: AutomationSort) => void;
}) {
  const { t } = useTranslation("automations");
  const reduceMotion = useReducedMotion();
  const [searchOpen, setSearchOpen] = React.useState(query.length > 0);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const closeSearch = () => {
    onQueryChange("");
    setSearchOpen(false);
  };

  return (
    <div className="flex items-center gap-1">
      <AnimatePresence initial={false} mode="popLayout">
        {searchOpen ? (
          <motion.div
            key="field"
            className="relative"
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, width: 36 }}
            animate={reduceMotion ? { opacity: 1 } : { opacity: 1, width: "min(15rem, 52vw)" }}
            exit={reduceMotion ? { opacity: 0 } : { opacity: 0, width: 36 }}
            transition={{ duration: reduceMotion ? 0 : 0.22, ease: [0.22, 1, 0.36, 1] }}
            onAnimationComplete={() => inputRef.current?.focus()}
          >
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              ref={inputRef}
              type="search"
              value={query}
              autoFocus
              onChange={(event) => onQueryChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  closeSearch();
                }
              }}
              onBlur={() => {
                if (!query) setSearchOpen(false);
              }}
              placeholder={searchLabel}
              aria-label={searchLabel}
              spellCheck={false}
              className="h-9 w-full rounded-xl border border-border/70 bg-card pl-9 pr-8 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:ring-4 focus-visible:ring-primary/15 [&::-webkit-search-cancel-button]:hidden"
            />
            <button
              type="button"
              onMouseDown={(event) => event.preventDefault()}
              onClick={closeSearch}
              aria-label={t("toolbar.closeSearch")}
              className="absolute right-1 top-1/2 inline-flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </motion.div>
        ) : (
          <motion.div key="icon" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <ToolbarButton label={searchLabel} onClick={() => setSearchOpen(true)}>
              <Search className="h-[17px] w-[17px]" aria-hidden />
            </ToolbarButton>
          </motion.div>
        )}
      </AnimatePresence>

      {filter && onFilterChange && counts ? (
        <DropdownMenu modal={false}>
          <DropdownMenuTrigger asChild>
            <ToolbarButton
              label={
                filter === "all"
                  ? t("filters.byStatus")
                  : t("filters.current", { label: t(`filters.status.${filter}`) })
              }
              marked={filter !== "all"}
            >
              <ListFilter className="h-[17px] w-[17px]" aria-hidden />
            </ToolbarButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52 rounded-xl p-1" onCloseAutoFocus={(event) => event.preventDefault()}>
            <DropdownMenuLabel className="px-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
              {t("filters.heading")}
            </DropdownMenuLabel>
            {STATUS_FILTERS.map(({ id, dot }) => {
              const label = t(`filters.status.${id}`);
              const on = filter === id;
              const live = id === "running" && counts.running > 0;
              return (
                <DropdownMenuItem
                  key={id}
                  role="menuitemradio"
                  aria-checked={on}
                  onSelect={() => onFilterChange(id)}
                  className={cn("gap-2.5 rounded-lg px-2.5 py-2 text-[13px]", on && "font-medium text-foreground")}
                >
                  <span className="relative flex h-2 w-2 flex-shrink-0 items-center justify-center" aria-hidden>
                    {dot ? (
                      <>
                        {live ? <span className={cn("absolute h-full w-full rounded-full opacity-60 motion-safe:animate-ping", dot)} /> : null}
                        <span className={cn("relative h-1.5 w-1.5 rounded-full", dot)} />
                      </>
                    ) : null}
                  </span>
                  <span className="flex-1">{label}</span>
                  <span className="text-xs tabular-nums text-muted-foreground">{counts[id]}</span>
                  <Check className={cn("text-primary", on ? "opacity-100" : "opacity-0")} aria-hidden />
                </DropdownMenuItem>
              );
            })}
            {filter !== "all" ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => onFilterChange("all")} className="rounded-lg px-2.5 py-2 text-[13px] text-muted-foreground">
                  {t("filters.clear")}
                </DropdownMenuItem>
              </>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}

      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <ToolbarButton label={t("sort.current", { label: t(`sort.options.${sort}.label`) })} marked={sort !== DEFAULT_SORT}>
            <ArrowUpDown className="h-[17px] w-[17px]" aria-hidden />
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52 rounded-xl p-1" onCloseAutoFocus={(event) => event.preventDefault()}>
          <DropdownMenuLabel className="px-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {t("sort.heading")}
          </DropdownMenuLabel>
          {SORT_OPTIONS.map((id) => {
            const on = sort === id;
            const label = t(`sort.options.${id}.label`);
            const hint = t(`sort.options.${id}.hint`);
            return (
              <DropdownMenuItem
                key={id}
                role="menuitemradio"
                aria-checked={on}
                onSelect={() => onSortChange(id)}
                className={cn("gap-2.5 rounded-lg px-2.5 py-2", on && "text-foreground")}
              >
                <span className="min-w-0 flex-1">
                  <span className={cn("block text-[13px]", on && "font-medium")}>{label}</span>
                  <span className="block text-[11px] text-muted-foreground">{hint}</span>
                </span>
                <Check className={cn("text-primary", on ? "opacity-100" : "opacity-0")} aria-hidden />
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

    </div>
  );
}
