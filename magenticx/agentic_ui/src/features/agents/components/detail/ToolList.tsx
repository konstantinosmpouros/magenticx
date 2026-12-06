import { useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";

import type { AgentToolRow, McpServer } from "@/shared/lib/types";
import { Skeleton } from "@/shared/ui/skeleton";
import { agentToolGroups, sourceBusyKey } from "@/features/agents/lib/toolGroups";
import { useToolGroupFilter } from "@/features/agents/hooks/useToolGroupFilter";
import { EmptyNote } from "@/features/agents/components/builder/inspector/fields";
import {
  BuiltinsFoldCard,
  Eyebrow,
  FilterSummary,
  ToolGroupCard,
} from "@/features/agents/components/tools/ToolGroupList";
import { ToolsSearchBar, type ShowOption, type SourceWords } from "@/features/agents/components/tools/ToolsFilter";

/**
 * The agent page's Tools tab: whether the agent may use each tool, drawn with
 * the builder's own cards (`components/tools`) so the two read as one product.
 *
 * One card per MCP server the user has (logo with its status dot, "host · 3 of
 * 46 on", a switch for the whole server — one batch request — and an arrow that
 * opens its tools), then any server only the agent's definition names. A server
 * that is off, needs a sign-in or a key, or can't be reached says so, links to
 * Plugins and can't be switched. Search and filter A sit in one bar. The
 * built-ins are always on, so they are one folded card for reference. Every
 * switch applies at once (`useAgentTools`); the one being saved goes busy.
 */

const SHOW: ShowOption[] = [
  { id: "all", label: "All", summary: "All tools" },
  { id: "on", label: "On", summary: "Showing tools that are on" },
  { id: "off", label: "Off", summary: "Showing tools that are off" },
];
const SUMMARIES = { on: SHOW[1].summary, off: SHOW[2].summary };
const SERVER_WORDS: SourceWords = { heading: "Server", all: "All servers", find: "Find a server" };

export function ToolList({
  tools,
  servers = [],
  loading = false,
  togglingKey = null,
  onToggle,
  onSetAll,
  pluginsHref,
}: {
  tools: AgentToolRow[];
  /** The user's MCP servers (Plugins), for each card's logo, status and order. */
  servers?: McpServer[];
  loading?: boolean;
  /** The row (its key) or the source (`source:<id>`) being saved. */
  togglingKey?: string | null;
  onToggle?: (row: AgentToolRow) => void;
  /** Turn several tools of one source on or off in one request; `busyKey` is `source:<id>`. */
  onSetAll?: (busyKey: string, rows: AgentToolRow[], on: boolean) => void;
  /** Plugins → MCP servers: where servers are added, connected or switched on. */
  pluginsHref?: string;
}) {
  const navigate = useNavigate();
  const groups = useMemo(() => agentToolGroups(tools, servers), [tools, servers]);
  const builtins = useMemo(() => tools.filter((row) => row.kind === "builtin"), [tools]);
  const byKey = useMemo(() => new Map(tools.map((row) => [row.key, row])), [tools]);
  const filter = useToolGroupFilter(groups, { summaries: SUMMARIES });
  const onCount = groups.reduce((sum, group) => sum + group.rows.filter((row) => row.on).length, 0);

  if (loading) {
    return (
      <div className="mx-auto max-w-3xl space-y-2" aria-busy="true" aria-label="Loading tools">
        {Array.from({ length: 4 }).map((_, i) => (
          <Skeleton key={i} className="h-[4.25rem] rounded-2xl" />
        ))}
      </div>
    );
  }

  const rowsFor = (keys: string[]) =>
    keys.map((key) => byKey.get(key)).filter((row): row is AgentToolRow => Boolean(row));
  // A row's switch is one tool; a card's switch is always one batch for the server.
  const setRow = (keys: string[], on: boolean) => {
    for (const row of rowsFor(keys)) if (row.enabled !== on) onToggle?.(row);
  };
  const setGroup = (groupId: string) => (keys: string[], on: boolean) => {
    const rows = rowsFor(keys).filter((row) => row.enabled !== on);
    if (rows.length) onSetAll?.(sourceBusyKey(groupId), rows, on);
  };
  const pluginsLink = (label: string) =>
    pluginsHref ? (
      <Link to={pluginsHref} className="font-medium text-primary hover:underline focus-ring">
        {label}
      </Link>
    ) : (
      label
    );

  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-4">
      <div>
        <div className="flex items-center justify-between gap-3">
          <h3 className="text-[15px] font-semibold text-foreground">Tools</h3>
          <span className="flex-shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-primary">
            {onCount} on
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
          Switch on the MCP tools this agent may use. It applies to your next message. Built-in tools are
          always on.
        </p>
      </div>

      {groups.length ? (
        <ToolsSearchBar
          query={filter.query}
          onQuery={filter.setQuery}
          show={filter.show}
          onShow={filter.setShow}
          showOptions={SHOW}
          sources={groups}
          sourceWords={SERVER_WORDS}
          picked={filter.picked}
          onPicked={filter.setPicked}
        />
      ) : null}
      <FilterSummary words={filter.words} count={filter.shownCount} onClear={filter.clearFilters} />

      <section aria-label="MCP servers" className="flex flex-col gap-2">
        <Eyebrow title="MCP servers" aside={groups.length ? `${groups.length} added` : null} />
        {!groups.length ? (
          <EmptyNote>You haven&apos;t added an MCP server yet. Add one in {pluginsLink("Plugins → MCP servers")}, then switch its tools on here.</EmptyNote>
        ) : !filter.shown.length ? (
          <EmptyNote>
            {filter.query.trim() ? `No tool matches “${filter.query.trim()}”.` : "No tool fits these filters."}
          </EmptyNote>
        ) : (
          <ul className="flex flex-col gap-2">
            {filter.shown.map((group) => (
              <ToolGroupCard
                key={group.id}
                group={group}
                query={filter.query}
                open={filter.isOpen(group)}
                onToggleOpen={() => filter.toggleOpen(group.id)}
                word="on"
                rowLabel={(row) => `${row.name}: ${row.on ? "on" : "off"} for this agent`}
                groupLabel={(state) =>
                  `${group.name}: ${state === "on" ? "switch every tool off" : "switch every tool on"}`
                }
                onSetRows={setRow}
                onSetGroup={setGroup(group.id)}
                busyRowKey={togglingKey}
                busy={togglingKey === sourceBusyKey(group.id)}
                pluginsHref={pluginsHref}
                onOpenPlugins={(event) => {
                  if (!pluginsHref) return;
                  event.preventDefault();
                  navigate(pluginsHref);
                }}
              />
            ))}
          </ul>
        )}
      </section>

      {builtins.length ? (
        <section aria-label="Built-in tools" className="flex flex-col gap-2">
          <Eyebrow title="Built-in" aside="always on" />
          <BuiltinsFoldCard
            tools={builtins.map((row) => ({ name: row.name, description: row.description || row.group }))}
          />
        </section>
      ) : null}

      <p className="px-1 text-xs leading-relaxed text-muted-foreground">
        Add or remove servers in {pluginsLink("Plugins → MCP servers")}.
      </p>
    </div>
  );
}
