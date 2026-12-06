import { useMemo, useState } from "react";
import {
  Check,
  ChevronRight,
  KeyRound,
  Link2,
  Loader2,
  LogIn,
  PenLine,
  Plus,
  Search,
  type LucideIcon,
} from "lucide-react";

import { Button } from "@/shared/ui/button";
import type { McpCatalogueEntry } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import {
  activeFilterCount,
  catalogueNeed,
  categoryLabel,
  filterCatalogue,
  NO_CATALOGUE_FILTER,
  type McpCatalogueFilter,
  type McpCatalogueNeed,
} from "@/features/plugins/lib/mcpServers";
import { McpCatalogueFilterMenu, McpCatalogueFilterPills } from "./McpCatalogueFilterMenu";
import { TOUCH_HIT_SM } from "@/features/plugins/lib/styles";
import { McpServerTile } from "@/shared/ui/McpServerTile";

/**
 * Step 1 of "+ New MCP server" (plan 46 §4.4.1): a search, a filter, a custom
 * server of your own, then the catalogue as cards — two to a row on a wide
 * screen, one on a phone.
 *
 * Each card shows the vendor's logo, name and kind, two lines of description,
 * and at its foot what adding it asks for (nothing, an optional or a required
 * key, a sign-in at the vendor) beside the same "Add" every card has. The
 * filter lives behind one button (a small panel of choices), its choices shown
 * as removable pills while on, so the search bar stays quiet.
 *
 * A server the user added by URL at an entry's address marks the entry
 * "Added by URL", with Replace: the dialog then offers the catalogue version
 * in its place.
 *
 * Not shadcn's Command list any more: its one-column, arrow-key listbox does
 * not hold a card grid. The cards are plain buttons in tab order instead.
 */
const NEED_ICON: Record<McpCatalogueNeed["kind"], LucideIcon> = {
  free: Check,
  optional_key: KeyRound,
  required_key: KeyRound,
  sign_in: LogIn,
};

export function McpCataloguePicker({
  catalogue,
  addingId,
  onPick,
  onCustom,
}: {
  catalogue: McpCatalogueEntry[];
  /** The entry being added, while it is. */
  addingId: string | null;
  onPick: (entry: McpCatalogueEntry) => void;
  onCustom: () => void;
}) {
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<McpCatalogueFilter>(NO_CATALOGUE_FILTER);
  const shown = useMemo(() => filterCatalogue(catalogue, query, filter), [catalogue, query, filter]);
  const filtered = Boolean(query.trim()) || activeFilterCount(filter) > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-1.5 px-4 pt-1 sm:px-5">
        <label className="relative flex h-9 min-w-0 flex-1 items-center">
          <Search className="pointer-events-none absolute left-3 h-4 w-4 text-muted-foreground" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search the catalogue"
            aria-label="Search the catalogue"
            spellCheck={false}
            // The same field as the Automations toolbar's search.
            className="h-9 w-full rounded-xl border border-border/70 bg-card pl-9 pr-3 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:ring-4 focus-visible:ring-primary/15 [&::-webkit-search-cancel-button]:hidden"
          />
        </label>
        <McpCatalogueFilterMenu catalogue={catalogue} filter={filter} onChange={setFilter} shown={shown.length} />
      </div>
      <McpCatalogueFilterPills filter={filter} onChange={setFilter} />

      <div className="mt-3 min-h-[min(24rem,50dvh)] flex-1 overflow-y-auto px-4 pb-5 scrollbar-muted sm:px-5">
        <button
          type="button"
          onClick={onCustom}
          className="group flex w-full items-center gap-3 rounded-2xl border border-dashed border-border px-3.5 py-3 text-left transition-colors hover:border-primary/40 hover:bg-[hsl(var(--hover-surface))] focus-ring"
        >
          <span
            aria-hidden
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-dashed border-border text-muted-foreground"
          >
            <PenLine className="h-4 w-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-semibold text-foreground">Custom server</span>
            <span className="block truncate text-xs text-muted-foreground">
              Any remote MCP server by its https:// URL
            </span>
          </span>
          <ChevronRight className="h-4 w-4 text-muted-foreground transition-transform group-hover:translate-x-0.5" aria-hidden />
        </button>

        <div className="mb-2.5 mt-5 flex items-baseline justify-between px-0.5 text-xs font-medium text-muted-foreground">
          <span>Catalogue</span>
          <span>
            {filtered ? `${shown.length} of ${catalogue.length}` : catalogue.length}{" "}
            {catalogue.length === 1 ? "server" : "servers"}
          </span>
        </div>

        {shown.length ? (
          <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2" aria-label="Catalogue">
            {shown.map((entry) => (
              <li key={entry.id}>
                <CatalogueCard
                  entry={entry}
                  busy={addingId === entry.id}
                  disabled={addingId !== null && addingId !== entry.id}
                  onPick={() => onPick(entry)}
                />
              </li>
            ))}
          </ul>
        ) : (
          <div className="rounded-2xl border border-border/70 px-4 py-8 text-center">
            <p className="text-sm text-foreground">No catalogue server matches.</p>
            <p className="mt-1 text-xs text-muted-foreground">
              {activeFilterCount(filter) ? (
                <button
                  type="button"
                  onClick={() => setFilter(NO_CATALOGUE_FILTER)}
                  className="font-medium text-primary hover:underline focus-ring rounded"
                >
                  Clear the filters
                </button>
              ) : (
                "Add it as a custom server above."
              )}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

/** One catalogue server: logo, name and kind, two lines of description, then what it needs and Add. */
function CatalogueCard({
  entry,
  busy,
  disabled,
  onPick,
}: {
  entry: McpCatalogueEntry;
  busy: boolean;
  disabled: boolean;
  onPick: () => void;
}) {
  const need = catalogueNeed(entry);
  const NeedIcon = NEED_ICON[need.kind];
  return (
    <article
      aria-label={entry.name}
      className={cn(
        "flex h-full flex-col rounded-2xl border border-border/70 bg-card p-4 transition-[border-color,box-shadow] duration-200",
        !entry.added && "hover:border-primary/30 hover:shadow-[0_8px_24px_-12px_hsl(var(--primary)/0.35)]",
      )}
    >
      <div className="flex items-center gap-3">
        <McpServerTile host={entry.logoHost} name={entry.name} size="lg" />
        <div className="min-w-0">
          <h3 className="truncate text-sm font-semibold text-foreground">{entry.name}</h3>
          <p className="truncate text-xs text-muted-foreground">{categoryLabel(entry.category)}</p>
        </div>
      </div>
      {entry.description ? (
        <p className="mb-3 mt-3 line-clamp-2 text-[13px] leading-relaxed text-muted-foreground">{entry.description}</p>
      ) : null}
      <div className="mt-auto flex items-center justify-between gap-2 border-t border-border/50 pt-3">
        <span
          className={cn(
            "flex min-w-0 items-center gap-1.5 text-xs",
            need.kind === "free" ? "text-success" : "text-muted-foreground",
          )}
        >
          <NeedIcon className="h-3.5 w-3.5 shrink-0" aria-hidden />
          <span className="truncate">{need.text}</span>
        </span>
        {entry.addedByUrl ? (
          <span className="flex shrink-0 items-center gap-1.5">
            <span className="flex items-center gap-1 text-xs font-medium text-muted-foreground">
              <Link2 className="h-3.5 w-3.5" aria-hidden /> Added by URL
            </span>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={onPick}
              disabled={disabled || busy}
              aria-label={`Replace ${entry.name} added by URL with the catalogue version`}
              className={cn("h-8 shrink-0 rounded-full px-3 text-xs", TOUCH_HIT_SM)}
            >
              {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
              Replace
            </Button>
          </span>
        ) : entry.added ? (
          <span className="flex shrink-0 items-center gap-1 px-1 text-xs font-medium text-muted-foreground">
            <Check className="h-3.5 w-3.5" aria-hidden /> Added
          </span>
        ) : (
          <Button
            type="button"
            size="sm"
            onClick={onPick}
            disabled={disabled || busy}
            aria-label={`Add ${entry.name}`}
            className="h-8 shrink-0 gap-1 rounded-full px-3.5"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : <Plus className="h-3.5 w-3.5" aria-hidden />}
            {busy ? "Adding" : "Add"}
          </Button>
        )}
      </div>
    </article>
  );
}
