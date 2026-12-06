import { useMemo, useState, type ReactNode } from "react";
import { Check, ListFilter, Search } from "lucide-react";

import { cn } from "@/shared/lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Segmented } from "@/shared/ui/segmented";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import type { McpServerPicks, McpToolShow } from "@/features/agents/lib/builderMcpTools";

/**
 * The Tools tab's search bar with its filter inside it (the approved "A"
 * design): a filter icon at the bar's right end opens a popover with Show as
 * three buttons on top, then a short server list with its own "Find a server"
 * box — about six rows tall and scrolling past that, so it is the same height
 * with five servers or fifty — then "Clear filters". A small count on the icon
 * says how many filters are on.
 *
 * Composed from the shared Popover and Segmented rather than a menu: the
 * popover holds an input, which a Radix menu's typeahead would swallow.
 */

const SHOW_OPTIONS: { id: McpToolShow; label: string }[] = [
  { id: "all", label: "All" },
  { id: "on", label: "On" },
  { id: "off", label: "Off" },
];

export function ToolsSearchBar({
  query,
  onQuery,
  show,
  onShow,
  servers,
  picked,
  onPicked,
}: {
  query: string;
  onQuery: (value: string) => void;
  show: McpToolShow;
  onShow: (value: McpToolShow) => void;
  servers: McpServerPicks[];
  /** The servers kept (empty = every server). */
  picked: ReadonlySet<string>;
  onPicked: (next: ReadonlySet<string>) => void;
}) {
  const [find, setFind] = useState("");
  const active = (show !== "all" ? 1 : 0) + (picked.size ? 1 : 0);
  const found = useMemo(() => {
    const q = find.trim().toLowerCase();
    return q ? servers.filter((entry) => entry.server.name.toLowerCase().includes(q)) : servers;
  }, [servers, find]);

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
        placeholder="Search tools"
        aria-label="Search tools"
        spellCheck={false}
        className="h-10 w-full rounded-xl border border-border/70 bg-background/70 pl-9 pr-12 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground/80 hover:border-border focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/25"
      />
      <Popover>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={active ? `Filter tools (${active} on)` : "Filter tools"}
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
            Show
          </p>
          <Segmented value={show} options={SHOW_OPTIONS} onChange={onShow} ariaLabel="Show" size="sm" />

          <div className="my-2 h-px bg-border/60" aria-hidden />
          <p className="px-1.5 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
            Server
          </p>
          <div className="relative mb-1.5">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground"
              aria-hidden
            />
            <input
              value={find}
              onChange={(event) => setFind(event.target.value)}
              placeholder="Find a server"
              aria-label="Find a server"
              spellCheck={false}
              className="h-8 w-full rounded-lg border border-border/70 bg-background/70 pl-8 pr-2 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/80 focus-visible:border-primary/50 focus-visible:ring-2 focus-visible:ring-primary/25"
            />
          </div>
          {/* About six rows, then it scrolls: the popover keeps one height. */}
          <ul className="scrollbar-muted max-h-[13.5rem] overflow-y-auto overscroll-contain" aria-label="Servers">
            <li>
              <ServerOption label="All servers" checked={!picked.size} onSelect={() => onPicked(new Set())} />
            </li>
            {found.map((entry) => (
              <li key={entry.server.id}>
                <ServerOption
                  label={entry.server.name}
                  count={entry.tools.length}
                  checked={picked.has(entry.server.id)}
                  onSelect={() => toggleServer(entry.server.id)}
                  logo={<McpServerTile host={entry.server.logoHost} name={entry.server.name} size="sm" />}
                />
              </li>
            ))}
            {!found.length ? (
              <li className="px-2 py-2 text-xs text-muted-foreground">No server matches.</li>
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
            Clear filters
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
