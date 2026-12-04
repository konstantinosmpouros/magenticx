import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { motion, useReducedMotion } from "framer-motion";
import { AlertTriangle, Check, ListFilter, Lock, Search, ShieldCheck, Wrench } from "lucide-react";

import { cn, summarizeDescription } from "@/shared/lib/utils";
import { TOOL_CATEGORY_LABELS } from "@/shared/lib/consts";
import type { AgentToolRow } from "@/shared/lib/types";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { PluginsIcon } from "@/shared/ui/plugins-icon";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import {
  BUILT_IN_SOURCE,
  countEnabled,
  groupTools,
  isToolLocked,
  isToolOn,
  serverIdOf,
  toolSources,
  type ToolFilter,
  type ToolSource,
} from "@/features/agents/lib/agentTools";
import { SoftPanel, ToggleSwitch } from "@/shared/ui/surfaces";
import { ToolbarButton } from "@/shared/ui/toolbar-button";

/**
 * The agent's Tools tab: whether the agent may use each tool.
 *
 * Laid out like the Approvals tab beside it, so the two read as one page:
 * sources on the left (each MCP server, then Built-in), the chosen source's
 * tools on the right, and one search that runs across every source. Each MCP
 * server can be switched as a whole ("Turn all on / off", one request), which
 * is what someone switching off a gateway they don't need wants, instead of
 * flipping two dozen switches.
 *
 * A row says what the tool is in words a person scans: its name, what kind of
 * tool it is, the first sentence of its description (the full text — written
 * for the model, sometimes hundreds of words — is one click away, inline, so
 * it works on touch too), and whether it asks first. Built-in tools are part of
 * every agent and can't be switched off; they say so instead of showing a
 * switch that would do nothing.
 *
 * Only the tools scroll: the tab fills the page's height, so the sources on
 * the left, "Install more servers" under them, and the search with the
 * source's header stay in place while the list moves. The On / Off filter is
 * the shared toolbar filter button (the same icon and menu as Automations'
 * status filter), beside the search.
 *
 * The servers listed are the ones you installed in Plugins, plus any the
 * agent's own definition lists (plan 39, Q6): such a server loads whether or
 * not it is installed, and its header says so.
 */

type ToolListProps = {
  tools: AgentToolRow[];
  loading?: boolean;
  /** The row (its key) or the source (`source:<id>`) being saved. */
  togglingKey?: string | null;
  onToggle?: (row: AgentToolRow) => void;
  /** Turn every tool of one source on or off; `busyKey` is `source:<id>`. */
  onSetAll?: (busyKey: string, rows: AgentToolRow[], on: boolean) => void;
  emptyHint?: string;
  /** Plugins → MCP servers: "Install more servers in Plugins" under the list. */
  pluginsHref?: string;
};

const FILTERS: { id: ToolFilter; label: string }[] = [
  { id: "all", label: "All tools" },
  { id: "on", label: "On" },
  { id: "off", label: "Off" },
];

const sourceBusyKey = (id: string) => `source:${id}`;
const sourceIdOf = (row: AgentToolRow) => (row.kind === "builtin" ? BUILT_IN_SOURCE : serverIdOf(row));

export function ToolList({
  tools,
  loading = false,
  togglingKey = null,
  onToggle,
  onSetAll,
  emptyHint = "This agent has no tools to configure right now.",
  pluginsHref,
}: ToolListProps) {
  const reduceMotion = useReducedMotion();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<ToolFilter>("all");
  const [sourceId, setSourceId] = useState<string | null>(null);

  const sources = useMemo(() => toolSources(tools), [tools]);
  const totals = useMemo(() => countEnabled(tools), [tools]);
  const filterCounts: Record<ToolFilter, number> = {
    all: totals.total,
    on: totals.enabled,
    off: totals.total - totals.enabled,
  };
  const active = sources.find((entry) => entry.id === sourceId) ?? sources[0];
  const q = query.trim();
  // Search runs across every source; without one, the chosen source's tools.
  const sections = useMemo(
    () => groupTools(q ? tools : (active?.rows ?? []), { query: q, filter }),
    [tools, active, q, filter],
  );

  if (loading) {
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Loading tools">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-14 rounded-xl" />
        ))}
      </div>
    );
  }

  if (tools.length === 0) {
    return (
      <SoftPanel className="px-6 py-10 text-center">
        <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <Wrench size={18} aria-hidden />
        </span>
        <p className="text-sm font-semibold text-foreground">No tools</p>
        <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">{emptyHint}</p>
        {pluginsHref ? <PluginsLink href={pluginsHref} className="mt-3" /> : null}
      </SoftPanel>
    );
  }

  const pick = (id: string) => {
    setSourceId(id);
    setQuery("");
  };

  return (
    // Fills the tab's height (AgentDetail gives it the page's): only the tool list scrolls.
    <div className="flex h-full min-h-0 flex-col">
      <div className="grid min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)_auto] gap-3 sm:grid-cols-[11rem_minmax(0,1fr)] sm:grid-rows-1">
        {/* Sources: a list on wide screens, a select on a phone. */}
        <div className="sm:hidden">
          <Select value={active?.id} onValueChange={pick}>
            <SelectTrigger
              aria-label="Source"
              className="h-10 rounded-xl border-border/70 bg-background px-3 text-foreground focus-ring focus-visible:ring-offset-0 [@media(pointer:coarse)]:min-h-11"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rounded-xl border border-border/60 bg-popover text-popover-foreground shadow-lg">
              {sources.map((entry) => (
                <SelectItem key={entry.id} value={entry.id} className="rounded-lg [@media(pointer:coarse)]:min-h-11">
                  {entry.label} ({entry.builtin ? "always on" : `${entry.enabled}/${entry.total} on`})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {/* One element for both widths: on a phone (sources are the select
            above) only its link shows, moved under the list by `order-last`. */}
        <div className="order-last flex min-h-0 flex-col sm:order-none">
        <nav aria-label="Sources" className="scrollbar-muted hidden min-h-0 overflow-y-auto sm:block">
          <ul className="space-y-0.5">
            {sources.map((entry) => {
              const selected = !q && entry.id === active?.id;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => pick(entry.id)}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-ring",
                      selected
                        ? "bg-[hsl(var(--hover-surface-strong))] font-medium text-foreground"
                        : "text-muted-foreground hover:bg-[hsl(var(--hover-surface))] hover:text-foreground",
                    )}
                  >
                    <span className="truncate">{entry.label}</span>
                    {entry.builtin ? (
                      <Lock size={12} className="shrink-0 text-muted-foreground" aria-label="Always on" />
                    ) : (
                      <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
                        {entry.enabled}/{entry.total}
                      </span>
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>
          {/* Under the sources, where more of them come from; stays put too. */}
          {pluginsHref ? <PluginsLink href={pluginsHref} className="shrink-0 sm:mt-2" /> : null}
        </div>

        <div className="flex min-h-0 min-w-0 flex-col gap-3">
          <div className="flex shrink-0 items-center gap-1.5">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Search every tool"
                aria-label="Search tools"
                spellCheck={false}
                className="h-9 w-full rounded-xl border border-border/70 bg-card pl-9 pr-3 text-sm text-foreground outline-none transition-[border-color,box-shadow] placeholder:text-muted-foreground focus-visible:border-primary/60 focus-visible:ring-4 focus-visible:ring-primary/15"
              />
            </div>
            <DropdownMenu modal={false}>
              <DropdownMenuTrigger asChild>
                <ToolbarButton
                  label={filter === "all" ? "Filter tools" : `Filter: ${FILTERS.find((f) => f.id === filter)?.label}`}
                  marked={filter !== "all"}
                >
                  <ListFilter className="h-[17px] w-[17px]" aria-hidden />
                </ToolbarButton>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48 rounded-xl p-1" onCloseAutoFocus={(event) => event.preventDefault()}>
                <DropdownMenuLabel className="px-2.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  Show
                </DropdownMenuLabel>
                {FILTERS.map(({ id, label }) => {
                  const on = filter === id;
                  return (
                    <DropdownMenuItem
                      key={id}
                      role="menuitemradio"
                      aria-checked={on}
                      onSelect={() => setFilter(id)}
                      className={cn("gap-2.5 rounded-lg px-2.5 py-2 text-[13px]", on && "font-medium text-foreground")}
                    >
                      <span className="flex-1">{label}</span>
                      <span className="text-xs tabular-nums text-muted-foreground">{filterCounts[id]}</span>
                      <Check className={cn("text-primary", on ? "opacity-100" : "opacity-0")} aria-hidden />
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {!q && active ? (
            <div className="shrink-0">
            <SourceHeader
              source={active}
              busy={togglingKey === sourceBusyKey(active.id)}
              onSetAll={onSetAll}
            />
            </div>
          ) : null}

          <motion.div
            key={q ? "search" : active?.id}
            initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.18, ease: "easeOut" }}
            className="scrollbar-muted min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain pb-4"
          >
            {sections.length === 0 ? (
              <p className="px-1 text-sm text-muted-foreground">
                {q ? `No tool matches “${q}”.` : filter === "on" ? "Nothing here is on." : "Nothing here is off."}
              </p>
            ) : (
              sections.map((section) => (
                <section key={section.id} aria-label={`${section.label} tools`}>
                  {/* A heading only where it tells you something: built-in
                      families, or a search spanning sources. */}
                  {q || section.builtin ? (
                    <p className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                      {section.label}
                    </p>
                  ) : null}
                  <ul className="divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-background/50">
                    {section.tools.map((row) => (
                      <ToolItem
                        key={row.key}
                        row={row}
                        busy={togglingKey === row.key || togglingKey === sourceBusyKey(sourceIdOf(row))}
                        onToggle={onToggle}
                      />
                    ))}
                  </ul>
                </section>
              ))
            )}
          </motion.div>
        </div>
      </div>

    </div>
  );
}

/** Where more servers come from: the Plugins page's MCP servers tab. */
function PluginsLink({ href, className }: { href: string; className?: string }) {
  return (
    <Link
      to={href}
      className={cn(
        "inline-flex min-h-8 items-center gap-1.5 rounded-lg px-1 text-xs font-medium text-primary hover:underline focus-ring [@media(pointer:coarse)]:min-h-11",
        className,
      )}
    >
      <PluginsIcon className="h-3.5 w-3.5" aria-hidden /> Install more servers in Plugins
    </Link>
  );
}

/** The chosen source's name, what it is, and (an MCP server) its all-on / all-off. */
function SourceHeader({
  source,
  busy,
  onSetAll,
}: {
  source: ToolSource;
  busy: boolean;
  onSetAll?: ToolListProps["onSetAll"];
}) {
  const allOn = source.enabled === source.total;
  const allOff = source.enabled === 0;
  // Listed by the agent's own definition but not installed in your Plugins:
  // it loads anyway (plan 39, Q6) — say why it is here.
  const notInstalled = !source.builtin && source.rows.some((row) => row.serverInstalled === false);
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-1">
      <div className="min-w-0 flex-1">
        <h3 className="truncate text-sm font-semibold text-foreground">{source.label}</h3>
        <p className="text-xs text-muted-foreground">
          {source.builtin
            ? "Part of every agent and always on."
            : notInstalled
              ? "Not in your Plugins · loaded because this agent lists it"
              : `MCP server · ${source.enabled} of ${source.total} on`}
        </p>
      </div>
      {!source.builtin && onSetAll ? (
        <div className="flex shrink-0 items-center gap-1.5">
          <BulkButton disabled={busy || allOn} onClick={() => onSetAll(sourceBusyKey(source.id), source.rows, true)}>
            Turn all on
          </BulkButton>
          <BulkButton disabled={busy || allOff} onClick={() => onSetAll(sourceBusyKey(source.id), source.rows, false)}>
            Turn all off
          </BulkButton>
        </div>
      ) : null}
    </div>
  );
}

function BulkButton({ disabled, onClick, children }: { disabled: boolean; onClick: () => void; children: string }) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="h-8 rounded-full border border-border/70 px-3 text-xs font-medium text-foreground transition-[background-color,opacity,transform] duration-150 hover:bg-[hsl(var(--hover-surface))] active:scale-[0.97] focus-ring disabled:pointer-events-none disabled:opacity-45 [@media(pointer:coarse)]:min-h-11"
    >
      {children}
    </button>
  );
}

function ToolItem({
  row,
  busy,
  onToggle,
}: {
  row: AgentToolRow;
  busy: boolean;
  onToggle?: (row: AgentToolRow) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const on = isToolOn(row);
  const locked = isToolLocked(row);
  const { summary, truncated } = useMemo(() => summarizeDescription(row.description), [row.description]);

  return (
    <li className={cn("flex items-start gap-3 px-4 py-3", !row.available && "bg-muted/20")}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("text-sm font-medium", on ? "text-foreground" : "text-muted-foreground")}>
            {row.name}
          </span>
          <span className="rounded-full bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">
            {TOOL_CATEGORY_LABELS[row.category]}
          </span>
          {row.approval && row.approvalLocked && row.approvalReason ? (
            // Plan 46: an untrusted server's tool always asks; the reason is
            // the label itself, so it reads on touch without a hover hint.
            <span
              className="inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground"
              title="Mark this server Trusted in Plugins to change this."
            >
              <Lock size={12} aria-hidden /> {row.approvalReason}
            </span>
          ) : row.approval ? (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground" title="Set in the Approvals tab">
              <ShieldCheck size={12} aria-hidden /> Asks first
            </span>
          ) : null}
          {!row.available ? (
            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-warning">
              <AlertTriangle size={12} aria-hidden /> Unavailable
            </span>
          ) : null}
        </div>
        {summary ? (
          expanded ? (
            <div className="scrollbar-muted mt-1 max-h-48 overflow-y-auto overscroll-contain whitespace-pre-line text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
              {row.description.trim()}
            </div>
          ) : (
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">{summary}</p>
          )
        ) : null}
        {truncated ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            aria-expanded={expanded}
            className="mt-1 rounded text-xs font-medium text-primary hover:underline focus-ring"
          >
            {expanded ? "Show less" : "Show more"}
          </button>
        ) : null}
        {!row.available && row.unavailableReason ? (
          <p className="mt-1 text-xs text-warning">{row.unavailableReason}</p>
        ) : null}
      </div>
      {locked ? (
        <span className="mt-0.5 inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground" title="Built-in tools are part of every agent and can't be switched off.">
          <Lock size={12} aria-hidden /> Always on
        </span>
      ) : (
        <span className="mt-0.5 flex shrink-0">
          <ToggleSwitch
            size="sm"
            checked={on}
            disabled={busy || !onToggle}
            onToggle={() => onToggle?.(row)}
            label={`${on ? "Disable" : "Enable"} ${row.name}`}
          />
        </span>
      )}
    </li>
  );
}
