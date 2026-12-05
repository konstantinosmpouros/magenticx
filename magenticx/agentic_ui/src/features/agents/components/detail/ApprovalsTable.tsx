import { useMemo, useState, type ReactNode } from "react";
import { Check, Hand, ListFilter, Lock, Search, ShieldCheck } from "lucide-react";

import { APPROVAL_MODE_LABELS } from "@/shared/lib/consts";
import { cn } from "@/shared/lib/utils";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/shared/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { SoftPanel, ToggleSwitch } from "@/shared/ui/surfaces";
import { ToolbarButton } from "@/shared/ui/toolbar-button";
import type { GateRow } from "@/features/agents/lib/approvalGates";

/**
 * The Approvals tab: the tools the agent asks you about first in the
 * "Ask for selected tools" mode — that mode's "selected tools", and nothing
 * else (in every other mode the mode alone decides; the agents service's
 * `approval_policy` applies the same rule).
 *
 * One switch per tool, "Asks you". Sources on the left (Built-in, then each
 * MCP server) with how many of theirs are selected; one search across them and
 * the shared toolbar filter (all / selected / not selected). A tool that asks
 * whatever you set (`execute`, or a server you haven't marked Trusted) says
 * "Always asks" instead of a switch; the helper tools that never ask
 * (`write_todos`, …) are left out — there is nothing to set on them. Shared by
 * the agent page and the builder (which adds its own revert control per row
 * through `trailing`).
 */

const BUILT_IN = "__builtin__";

type SelectedFilter = "all" | "selected" | "not_selected";

const FILTERS: { id: SelectedFilter; label: string }[] = [
  { id: "all", label: "All tools" },
  { id: "selected", label: "Asks you" },
  { id: "not_selected", label: "Runs on its own" },
];

/** A server you added is keyed by its id (two may share a name); anything else by its group. */
const sourceKeyOf = (row: GateRow) => (row.builtin ? BUILT_IN : (row.serverId ?? row.group));

/** Selected: a switch that is on, or a tool that always asks. */
const asksYou = (row: GateRow) => row.locked || row.on;

type ApprovalsTableProps = {
  rows: GateRow[];
  loading?: boolean;
  /** The row being saved, so only its switch goes busy. */
  togglingKey?: string | null;
  onToggle: (row: GateRow, on: boolean) => void;
  /** Extra controls under a row (the builder's "back to default"). */
  trailing?: (row: GateRow) => ReactNode;
  emptyHint?: string;
  /**
   * Fill the parent's height and scroll only the tool list (the agent page's
   * Approvals tab, like its Tools tab); off, the table grows with its rows.
   */
  fill?: boolean;
};

export function ApprovalsTable({
  rows,
  loading = false,
  togglingKey = null,
  onToggle,
  trailing,
  emptyHint = "This agent has no tools to gate.",
  fill = false,
}: ApprovalsTableProps) {
  const [source, setSource] = useState(BUILT_IN);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<SelectedFilter>("all");

  // Helpers never ask: nothing to set, so they are not listed.
  const settable = useMemo(() => rows.filter((row) => row.gateable || row.locked), [rows]);

  const sources = useMemo(() => {
    const groups = new Map<string, { label: string; rows: GateRow[] }>();
    for (const row of settable) {
      const id = sourceKeyOf(row);
      const entry = groups.get(id);
      if (entry) entry.rows.push(row);
      else groups.set(id, { label: row.builtin ? "Built-in" : row.group, rows: [row] });
    }
    const builtIn = groups.get(BUILT_IN);
    groups.delete(BUILT_IN);
    return [
      ...(builtIn ? [{ id: BUILT_IN, ...builtIn }] : []),
      ...[...groups.entries()]
        .map(([id, entry]) => ({ id, ...entry }))
        .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
    ];
  }, [settable]);

  const active = sources.find((entry) => entry.id === source) ?? sources[0];
  const q = query.trim().toLowerCase();
  // Search runs across every source; without one, the selected source's rows.
  const shown = useMemo(
    () =>
      (q ? settable : (active?.rows ?? []))
        .filter((row) => !q || row.name.toLowerCase().includes(q) || row.description.toLowerCase().includes(q))
        .filter((row) => filter === "all" || (filter === "selected") === asksYou(row))
        // Always-asks first, then by name: the fixed ones are not mixed into the choices.
        .sort((a, b) => Number(b.locked) - Number(a.locked) || a.name.localeCompare(b.name)),
    [settable, active, q, filter],
  );
  const counts: Record<SelectedFilter, number> = {
    all: settable.length,
    selected: settable.filter(asksYou).length,
    not_selected: settable.filter((row) => !asksYou(row)).length,
  };

  if (loading) {
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Loading tools">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-12 rounded-xl" />
        ))}
      </div>
    );
  }

  if (settable.length === 0) {
    return (
      <SoftPanel className="px-6 py-10 text-center">
        <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-muted/50 text-muted-foreground">
          <ShieldCheck size={18} aria-hidden />
        </span>
        <p className="text-sm text-muted-foreground">{emptyHint}</p>
      </SoftPanel>
    );
  }

  return (
    <div className={cn(fill ? "flex h-full min-h-0 flex-col gap-4" : "space-y-4")}>
      <div className="flex shrink-0 items-start gap-3">
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] bg-primary/10 text-primary">
          <Hand className="h-4 w-4" aria-hidden />
        </span>
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-foreground">{APPROVAL_MODE_LABELS.ask_selected}</h3>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Applies in the {APPROVAL_MODE_LABELS.ask_selected} mode: switch on the tools you want the agent to
            ask you about first. The rest run on their own.
          </p>
        </div>
      </div>

      <div
        className={cn(
          "grid gap-3 sm:grid-cols-[11rem_minmax(0,1fr)]",
          fill && "min-h-0 flex-1 grid-rows-[auto_minmax(0,1fr)] sm:grid-rows-1",
        )}
      >
        {/* Sources: a list on wide screens, a select on a phone. */}
        <div className="sm:hidden">
          <Select value={active?.id} onValueChange={setSource}>
            <SelectTrigger
              aria-label="Source"
              className="h-10 rounded-xl border-border/70 bg-background px-3 text-foreground focus-ring focus-visible:ring-offset-0 [@media(pointer:coarse)]:min-h-11"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent className="rounded-xl border border-border/60 bg-popover text-popover-foreground shadow-lg">
              {sources.map((entry) => (
                <SelectItem key={entry.id} value={entry.id} className="rounded-lg [@media(pointer:coarse)]:min-h-11">
                  {entry.label} ({entry.rows.filter(asksYou).length} selected)
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <nav aria-label="Sources" className={cn("hidden sm:block", fill && "scrollbar-muted min-h-0 overflow-y-auto")}>
          <ul className="space-y-0.5">
            {sources.map((entry) => {
              const selected = !q && entry.id === active?.id;
              return (
                <li key={entry.id}>
                  <button
                    type="button"
                    aria-current={selected ? "true" : undefined}
                    onClick={() => {
                      setSource(entry.id);
                      setQuery("");
                    }}
                    className={cn(
                      "flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-ring",
                      selected
                        ? "bg-[hsl(var(--hover-surface-strong))] font-medium text-foreground"
                        : "text-muted-foreground hover:bg-[hsl(var(--hover-surface))] hover:text-foreground",
                    )}
                  >
                    <span className="truncate">{entry.label}</span>
                    <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                      {entry.rows.filter(asksYou).length} selected
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className={cn("min-w-0", fill ? "flex min-h-0 flex-col gap-2" : "space-y-2")}>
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
              <DropdownMenuContent align="end" className="w-52 rounded-xl p-1" onCloseAutoFocus={(event) => event.preventDefault()}>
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
                      <span className="text-xs tabular-nums text-muted-foreground">{counts[id]}</span>
                      <Check className={cn("text-primary", on ? "opacity-100" : "opacity-0")} aria-hidden />
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {shown.length === 0 ? (
            <p className="px-1 pt-1 text-sm text-muted-foreground">
              {q ? `No tool matches “${query}”.` : "Nothing here."}
            </p>
          ) : (
            <>
              <p className="shrink-0 px-4 pt-1 text-right text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
                Asks you
              </p>
              <div className={cn(fill && "scrollbar-muted min-h-0 flex-1 overflow-y-auto overscroll-contain pb-4")}>
              <ul className="divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-background/50">
                {shown.map((row) => (
                  <GateItem
                    key={row.key}
                    row={row}
                    busy={togglingKey === row.key}
                    onToggle={onToggle}
                    trailing={trailing?.(row)}
                  />
                ))}
              </ul>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function GateItem({
  row,
  busy,
  onToggle,
  trailing,
}: {
  row: GateRow;
  busy: boolean;
  onToggle: (row: GateRow, on: boolean) => void;
  trailing?: ReactNode;
}) {
  return (
    <li className="px-4 py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <code className="block truncate font-mono text-[13px] font-semibold text-foreground">{row.name}</code>
          {row.description ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground" title={row.description}>
              {row.description}
            </p>
          ) : null}
        </div>
        {row.locked ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-2.5 py-1 text-[11px] text-muted-foreground"
            title={
              row.untrusted
                ? "This server isn't Trusted, so its tools always ask. Mark it Trusted in Plugins to change that."
                : "Running code always asks, except in Autopilot."
            }
          >
            <Lock className="h-3 w-3" aria-hidden /> Always asks
          </span>
        ) : (
          <ToggleSwitch
            checked={row.on}
            disabled={busy}
            onToggle={() => onToggle(row, !row.on)}
            label={`${row.name}: asks you`}
            size="sm"
          />
        )}
      </div>
      {trailing}
    </li>
  );
}
