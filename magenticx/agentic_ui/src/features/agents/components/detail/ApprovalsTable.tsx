import { useMemo, useState, type ReactNode } from "react";
import { Lock, MessageCircleQuestion, Search, ShieldCheck } from "lucide-react";

import { APPROVAL_MODE_LABELS } from "@/shared/lib/consts";
import type { ApprovalMode } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";
import { Skeleton } from "@/shared/ui/skeleton";
import { TOOL_CATEGORY_LABELS } from "@/shared/lib/consts";
import { GATED_MODES, gateOutcome, type GateOutcome, type GateRow } from "@/features/agents/lib/approvalGates";
import { SoftPanel, ToggleSwitch } from "@/shared/ui/surfaces";

/**
 * "Ask first" per tool (plan 39 A4): which tools pause for you in the two
 * middle approval modes. Sources on the left (Built-in, then each MCP server),
 * one flat list on the right with plain sub-headings, no collapsible groups.
 * Each row says what happens **now**, under your current mode, so a switch is
 * never a mystery. Shared by the agent page and the builder (which adds its
 * own revert control per row through ``trailing``).
 */

const BUILT_IN = "__builtin__";

const OUTCOME_LABELS: Record<GateOutcome, string> = { asks: "asks", runs: "runs", never: "never asks" };

/** A server you added is keyed by its id (two may share a name); anything else by its group. */
const sectionKeyOf = (row: GateRow) => (row.builtin ? row.group : (row.serverId ?? row.group));

type ApprovalsTableProps = {
  rows: GateRow[];
  /** Your current approval mode: what "Now" is computed under. */
  mode: ApprovalMode;
  loading?: boolean;
  /** The row being saved, so only its switch goes busy. */
  togglingKey?: string | null;
  onToggle: (row: GateRow, on: boolean) => void;
  /** Extra controls under a row (the builder's "back to default"). */
  trailing?: (row: GateRow) => ReactNode;
  emptyHint?: string;
};

export function ApprovalsTable({
  rows,
  mode,
  loading = false,
  togglingKey = null,
  onToggle,
  trailing,
  emptyHint = "This agent has no tools to gate.",
}: ApprovalsTableProps) {
  const [source, setSource] = useState(BUILT_IN);
  const [query, setQuery] = useState("");
  const gatesCount = GATED_MODES.includes(mode);

  const sources = useMemo(() => {
    const servers = new Map<string, { label: string; rows: GateRow[] }>();
    const builtins: GateRow[] = [];
    for (const row of rows) {
      if (row.builtin) {
        builtins.push(row);
        continue;
      }
      const id = sectionKeyOf(row);
      const entry = servers.get(id);
      if (entry) entry.rows.push(row);
      else servers.set(id, { label: row.group, rows: [row] });
    }
    return [
      { id: BUILT_IN, label: "Built-in", rows: builtins },
      ...[...servers.entries()]
        .map(([id, entry]) => ({ id, ...entry }))
        .sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id)),
    ].filter((entry) => entry.rows.length > 0);
  }, [rows]);

  const active = sources.find((entry) => entry.id === source) ?? sources[0];
  const q = query.trim().toLowerCase();
  // Search runs across every source; without one, the selected source's rows.
  const shown = (q ? rows : (active?.rows ?? [])).filter(
    (row) => !q || row.name.toLowerCase().includes(q) || row.description.toLowerCase().includes(q),
  );
  const sections = useMemo(() => {
    const byGroup = new Map<string, GateRow[]>();
    for (const row of shown) byGroup.set(sectionKeyOf(row), [...(byGroup.get(sectionKeyOf(row)) ?? []), row]);
    return [...byGroup.entries()].map(([key, list]) => ({
      key,
      group: list[0]?.group ?? key,
      rows: [...list].sort((a, b) => a.name.localeCompare(b.name)),
    }));
  }, [shown]);

  if (loading) {
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Loading tools">
        {Array.from({ length: 5 }).map((_, i) => (
          <Skeleton key={i} className="h-12 rounded-xl" />
        ))}
      </div>
    );
  }

  if (rows.length === 0) {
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
    <div className="space-y-3">
      {/* Which mode "Now" is read under, and whether Ask first counts in it. */}
      <SoftPanel className="flex items-start gap-3 px-4 py-3">
        <ShieldCheck size={16} className="mt-0.5 shrink-0 text-primary" aria-hidden />
        <p className="text-sm text-muted-foreground">
          Your current mode is <span className="font-medium text-foreground">{APPROVAL_MODE_LABELS[mode]}</span>.{" "}
          {gatesCount
            ? "Tools set to Ask first pause for you."
            : `Ask first counts in ${APPROVAL_MODE_LABELS.ask_changes} and ${APPROVAL_MODE_LABELS.ask_selected}; in this mode it has no effect.`}
        </p>
      </SoftPanel>

      <div className="grid gap-3 sm:grid-cols-[11rem_minmax(0,1fr)]">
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
                  {entry.label} ({entry.rows.filter((r) => r.on).length} ask first)
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <nav aria-label="Sources" className="hidden sm:block">
          <ul className="space-y-0.5">
            {sources.map((entry) => {
              const selected = !q && entry.id === active?.id;
              const onCount = entry.rows.filter((r) => r.on && r.gateable).length;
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
                    <span className="shrink-0 tabular-nums text-xs text-muted-foreground">
                      {onCount}/{entry.rows.length}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </nav>

        <div className="min-w-0 space-y-3">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
            <input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search every tool"
              aria-label="Search tools"
              className="h-10 w-full rounded-xl border border-border/70 bg-background pl-9 pr-3 text-sm text-foreground placeholder:text-muted-foreground/70 focus-ring"
            />
          </div>

          {sections.length === 0 ? (
            <p className="px-1 text-sm text-muted-foreground">No tool matches “{query}”.</p>
          ) : (
            sections.map((section) => (
              <section key={section.key} aria-label={section.group}>
                <p className="mb-1.5 px-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
                  {section.group}
                </p>
                <ul className="divide-y divide-border/40 overflow-hidden rounded-2xl border border-border/60 bg-background/50">
                  {section.rows.map((row) => (
                    <GateItem
                      key={row.key}
                      row={row}
                      mode={mode}
                      busy={togglingKey === row.key}
                      onToggle={onToggle}
                      trailing={trailing?.(row)}
                    />
                  ))}
                </ul>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}

function GateItem({
  row,
  mode,
  busy,
  onToggle,
  trailing,
}: {
  row: GateRow;
  mode: ApprovalMode;
  busy: boolean;
  onToggle: (row: GateRow, on: boolean) => void;
  trailing?: ReactNode;
}) {
  const outcome = gateOutcome(row, mode);
  return (
    <li className="px-3.5 py-2.5">
      <div className="flex items-center gap-3">
        <div className="min-w-0 flex-1">
          <code className="block truncate font-mono text-xs font-medium text-foreground">{row.name}</code>
          {row.description ? (
            <p className="mt-0.5 truncate text-xs text-muted-foreground" title={row.description}>
              {row.description}
            </p>
          ) : null}
          {/* Why the gate can't be switched (plan 46): written out, not only
              in the Locked hint, so it reads on touch too. */}
          {row.locked && row.reason ? (
            <p className="mt-0.5 text-[11px] font-medium text-muted-foreground">{row.reason}</p>
          ) : null}
        </div>
        <span className="hidden shrink-0 rounded-full bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground md:inline">
          {TOOL_CATEGORY_LABELS[row.category]}
        </span>
        <span
          className={cn(
            "w-[6.5rem] shrink-0 whitespace-nowrap text-right text-xs tabular-nums",
            outcome === "asks" ? "font-medium text-warning" : "text-muted-foreground",
          )}
          title={`Under ${APPROVAL_MODE_LABELS[mode]}`}
        >
          Now: {OUTCOME_LABELS[outcome]}
        </span>
        {!row.gateable ? (
          <span
            className="inline-flex w-[4.5rem] shrink-0 items-center justify-center gap-1 text-[11px] text-muted-foreground"
            title="It only helps you follow the run, so it never asks."
          >
            <MessageCircleQuestion className="h-3 w-3" aria-hidden /> Helper
          </span>
        ) : row.locked ? (
          <span
            className="inline-flex w-[4.5rem] shrink-0 items-center justify-center gap-1 text-[11px] text-muted-foreground"
            title={
              row.untrusted
                ? "This server isn't Trusted, so its tools ask first in every mode. Mark it Trusted in Plugins to change that."
                : "Running code asks first in every mode but Autopilot; it can't be turned off."
            }
          >
            <Lock className="h-3 w-3" aria-hidden /> Locked
          </span>
        ) : (
          <span className="flex w-[4.5rem] shrink-0 justify-center">
            <ToggleSwitch
              checked={row.on}
              disabled={busy}
              onToggle={() => onToggle(row, !row.on)}
              label={`${row.name}: ask first`}
              size="sm"
            />
          </span>
        )}
      </div>
      {trailing}
    </li>
  );
}
