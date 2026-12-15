import { useMemo, useState, type ReactNode } from "react";
import { Check, Command, ListFilter, Search } from "lucide-react";
import { useTranslation } from "react-i18next";

import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Segmented } from "@/shared/ui/segmented";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import { BUILT_IN_GROUP, type ToolGroup, type ToolShow } from "@/features/agents/lib/toolGroups";

/**
 * The search bar of the builder's tool lists (Tools and Approvals) with its
 * filter inside it (the approved "A" design): a filter icon at the bar's right
 * end opens a popover with Show as three buttons on top, then a short list of
 * the cards' sources with its own find box — about six rows tall and scrolling
 * past that, so it is the same height with five servers or fifty — then
 * "Clear filters". A small count on the icon says how many filters are on.
 * Each tab names its own Show options and source words.
 *
 * Composed from the shared Popover and Segmented rather than a menu: the
 * popover holds an input, which a Radix menu's typeahead would swallow.
 */

/** A card's name in the source list: a server's own, or "Built-in" (`builtIn`, in the language on screen). */
const sourceLabel = (group: ToolGroup, builtIn: string): string =>
  group.id === BUILT_IN_GROUP ? builtIn : group.name;

/** One Show option: its button, and the words the filter line uses for it. */
export type ShowOption = { id: ToolShow; label: string; summary: string };

/** The words of the source list ("Server" / "All servers" / "Find a server"). */
export type SourceWords = { heading: string; all: string; find: string };

export function ToolsSearchBar({
  query,
  onQuery,
  show,
  onShow,
  showOptions,
  sources,
  sourceWords,
  picked,
  onPicked,
}: {
  query: string;
  onQuery: (value: string) => void;
  show: ToolShow;
  onShow: (value: ToolShow) => void;
  showOptions: ShowOption[];
  /** The cards the list can keep. */
  sources: ToolGroup[];
  sourceWords: SourceWords;
  /** The cards kept (empty = every card). */
  picked: ReadonlySet<string>;
  onPicked: (next: ReadonlySet<string>) => void;
}) {
  const { t } = useTranslation("agents");
  const builtIn = t("tools.builtIn");
  const [find, setFind] = useState("");
  const active = (show !== "all" ? 1 : 0) + (picked.size ? 1 : 0);
  const found = useMemo(() => {
    const q = find.trim().toLowerCase();
    return q ? sources.filter((group) => sourceLabel(group, builtIn).toLowerCase().includes(q)) : sources;
  }, [sources, find, builtIn]);

  const toggleServer = (id: string) => {
    const next = new Set(picked);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    onPicked(next);
  };

  return (
    <div className="relative">
      <Search
        className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <input
        value={query}
        onChange={(event) => onQuery(event.target.value)}
        placeholder={t("tools.search")}
        aria-label={t("tools.search")}
        spellCheck={false}
        className="h-10 w-full rounded-xl border border-border/70 bg-background/70 pl-9 pr-12 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/80 hover:border-border focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/25"
      />
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={active ? t("tools.filterActive", { count: active }) : t("tools.filter")}
            className={cn(
              "absolute right-1.5 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring data-[state=open]:bg-[hsl(var(--hover-surface-strong))] data-[state=open]:text-foreground after:absolute after:-inset-2 after:content-['']",
              active && "bg-[hsl(var(--hover-surface))] text-foreground",
            )}
          >
            <ListFilter className="h-4 w-4" aria-hidden />
            {active ? (
              <span
                className="absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-semibold tabular-nums text-primary-foreground"
                aria-hidden
              >
                {active}
              </span>
            ) : null}
          </button>
        </PopoverTrigger>
        <PopoverContent
          align="end"
          collisionPadding={12}
          className="w-[min(17rem,calc(100vw-2rem))] p-2"
          onOpenAutoFocus={(event) => event.preventDefault()}
        >
          <p className="px-1.5 pb-1.5 pt-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {t("tools.show.heading")}
          </p>
          <Segmented
            value={show}
            options={showOptions.map(({ id, label }) => ({ id, label }))}
            onChange={onShow}
            ariaLabel={t("tools.show.heading")}
            size="sm"
          />

          <div className="my-2 h-px bg-border/60" aria-hidden />
          <p className="px-1.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            {sourceWords.heading}
          </p>
          <div className="relative mb-1.5">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              value={find}
              onChange={(event) => setFind(event.target.value)}
              placeholder={sourceWords.find}
              aria-label={sourceWords.find}
              spellCheck={false}
              className="h-8 w-full rounded-lg border border-border/70 bg-background/70 pl-8 pr-2 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/80 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/25"
            />
          </div>
          {/* About six rows, then it scrolls: the popover keeps one height. */}
          <ul className="scrollbar-muted max-h-[13.5rem] overflow-y-auto overscroll-contain" aria-label={sourceWords.heading}>
            <li>
              <ServerOption label={sourceWords.all} checked={!picked.size} onSelect={() => onPicked(new Set())} />
            </li>
            {found.map((group) => (
              <li key={group.id}>
                <ServerOption
                  label={sourceLabel(group, builtIn)}
                  count={group.rows.length}
                  checked={picked.has(group.id)}
                  onSelect={() => toggleServer(group.id)}
                  logo={
                    group.id !== BUILT_IN_GROUP ? (
                      <McpServerTile host={group.server?.logoHost} name={group.name} size="sm" />
                    ) : (
                      <span className="flex h-5 w-5 items-center justify-center rounded-md bg-muted text-muted-foreground" aria-hidden>
                        <Command className="h-3 w-3" />
                      </span>
                    )
                  }
                />
              </li>
            ))}
            {!found.length ? (
              <li className="px-2 py-2 text-xs text-muted-foreground">{t("tools.nothingMatches")}</li>
            ) : null}
          </ul>

          <div className="my-2 h-px bg-border/60" aria-hidden />
          <button
            type="button"
            disabled={!active}
            onClick={() => {
              onShow("all");
              onPicked(new Set());
              setFind("");
            }}
            className="w-full rounded-lg px-2 py-1.5 text-left text-[13px] font-medium text-primary transition-colors hover:bg-[hsl(var(--hover-surface))] focus-ring disabled:cursor-default disabled:text-muted-foreground disabled:hover:bg-transparent [@media(pointer:coarse)]:min-h-11"
          >
            {t("tools.clearFilters")}
          </button>
        </PopoverContent>
      </Popover>
    </div>
  );
}

function ServerOption({
  label,
  count,
  checked,
  onSelect,
  logo,
}: {
  label: string;
  count?: number;
  checked: boolean;
  onSelect: () => void;
  logo?: ReactNode;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left text-[13px] transition-colors focus-ring [@media(pointer:coarse)]:min-h-11",
        checked
          ? "bg-[hsl(var(--hover-surface-strong))] font-medium text-foreground"
          : "text-foreground/90 hover:bg-[hsl(var(--hover-surface))]",
      )}
    >
      {logo}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count !== undefined ? (
        <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
      ) : null}
      <Check className={cn("h-3.5 w-3.5 flex-shrink-0 text-primary", checked ? "opacity-100" : "opacity-0")} aria-hidden />
    </button>
  );
}
