import { useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";

import { InfoCard, ToggleSwitch } from "@/shared/ui/surfaces";
import { cn } from "@/shared/lib/utils";
import type { Agent } from "@/shared/lib/types";
import { AsideRows } from "../server_parts/AsideRows";

/** Agents per page of the list. */
const PAGE_SIZE = 5;

const ICON_BUTTON =
  "relative grid h-7 w-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-40 after:absolute after:-inset-2 after:content-['']";

/**
 * A skill page's Agents card (plan 51): "Enabled on N of M agents", then the
 * agents with a switch each, five to a page. The header holds a search icon
 * (it opens a filter field) and, past five agents, a ‹ "1 / 4" › pager. The
 * agents it is on come first; the order is taken when the list loads or the
 * search changes, so a switch never moves its row under the pointer.
 */
export function SkillAgents({
  skillName,
  added,
  agents,
  loading,
  isOn,
  isBusy,
  onToggle,
}: {
  skillName: string;
  /** In the user's list (a catalogue skill not added yet has no switches to use). */
  added: boolean;
  agents: readonly Agent[];
  /** Some agent's assignments are still loading. */
  loading: boolean;
  isOn: (agentId: string) => boolean;
  /** Not loaded yet, or a write is running. */
  isBusy: (agentId: string) => boolean;
  onToggle: (agentId: string) => void;
}) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [page, setPage] = useState(1);
  const enabledOn = added ? agents.filter((agent) => isOn(agent.id)).length : 0;

  // The order is a snapshot: enabled first as the list stands when it loads or the search changes.
  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const matching = agents.filter((agent) => !needle || agent.name.toLowerCase().includes(needle));
    return [...matching].sort((a, b) => Number(isOn(b.id)) - Number(isOn(a.id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- re-sorted on load and search, never on a toggle
  }, [agents, query, loading]);

  const pageCount = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const current = Math.min(page, pageCount);
  const rows = shown.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE);

  const header = agents.length ? (
    <div className="flex items-center gap-0.5">
      <button
        type="button"
        onClick={() => {
          setSearching((open) => !open);
          setQuery("");
          setPage(1);
        }}
        aria-label={searching ? "Close the agent search" : "Search agents"}
        aria-expanded={searching}
        className={ICON_BUTTON}
      >
        <Search className="h-3.5 w-3.5" aria-hidden />
      </button>
      {shown.length > PAGE_SIZE ? (
        <nav aria-label="Agent pages" className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => setPage(current - 1)}
            disabled={current === 1}
            aria-label="Previous agents"
            className={ICON_BUTTON}
          >
            <ChevronLeft className="h-4 w-4" aria-hidden />
          </button>
          <span className="min-w-9 text-center text-xs tabular-nums text-muted-foreground">
            {current} / {pageCount}
          </span>
          <button
            type="button"
            onClick={() => setPage(current + 1)}
            disabled={current === pageCount}
            aria-label="Next agents"
            className={ICON_BUTTON}
          >
            <ChevronRight className="h-4 w-4" aria-hidden />
          </button>
        </nav>
      ) : null}
    </div>
  ) : null;

  return (
    <InfoCard title="Agents" headerAction={header} className="[&>div:last-child]:mt-3">
      <div className="space-y-3">
        <p className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <span
            aria-hidden
            className={cn("h-1.5 w-1.5 rounded-full", enabledOn ? "bg-success" : "bg-muted-foreground/40")}
          />
          {!added
            ? "Add it first; then pick the agents."
            : enabledOn
              ? `Enabled on ${enabledOn} of ${agents.length} ${agents.length === 1 ? "agent" : "agents"}`
              : "Not on any agent"}
        </p>
        {searching ? (
          <label className="flex h-8 items-center gap-2 rounded-lg border border-border/70 bg-background px-2.5 focus-within:border-primary/55">
            <Search className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden />
            <input
              type="search"
              value={query}
              autoFocus
              onChange={(event) => {
                setQuery(event.target.value);
                setPage(1);
              }}
              placeholder="Find an agent"
              aria-label="Find an agent"
              className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
            {query ? (
              <button type="button" onClick={() => setQuery("")} aria-label="Clear the agent search" className={ICON_BUTTON}>
                <X className="h-3 w-3" aria-hidden />
              </button>
            ) : null}
          </label>
        ) : null}
        {agents.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">None of your agents takes skills yet.</p>
        ) : rows.length === 0 ? (
          <p className="text-[13px] text-muted-foreground">No agent matches “{query.trim()}”.</p>
        ) : (
          <AsideRows>
            {rows.map((agent) => (
              <div key={agent.id} className="flex items-center justify-between gap-3 px-4 py-2.5">
                <span
                  className={cn(
                    "min-w-0 truncate text-[13px] font-medium",
                    added ? "text-foreground" : "text-muted-foreground",
                  )}
                >
                  {agent.name}
                </span>
                <ToggleSwitch
                  size="sm"
                  checked={added && isOn(agent.id)}
                  disabled={!added || isBusy(agent.id)}
                  onToggle={() => onToggle(agent.id)}
                  label={`${skillName} on ${agent.name}`}
                />
              </div>
            ))}
          </AsideRows>
        )}
      </div>
    </InfoCard>
  );
}
