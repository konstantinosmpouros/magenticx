import { useCallback, useEffect, useMemo, useRef } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight, Plus, Search, X } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import type { PluginsKind } from "@/shared/lib/types";
import { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import { useCatalogueSearch } from "@/features/plugins/hooks/useCatalogueSearch";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import {
  PAGE_SIZE,
  SHELF_SIZE,
  filterCount,
  filterCounts,
  filterEntries,
  filterSkills,
  pageCountOf,
  skillsShown,
} from "@/features/plugins/lib/browse";
import { BrowsePager } from "./browse_parts/BrowsePager";
import { FilterControl } from "./browse_parts/FilterControl";
import { FilterTokens } from "./browse_parts/FilterTokens";
import { GroupRow } from "./browse_parts/GroupRow";
import { McpCard } from "./browse_parts/McpCard";
import { SkillShelf } from "./browse_parts/SkillShelf";
import { KindHeading } from "./plugins_parts/KindHeading";
import { McpServersError } from "./mcp_parts/McpServersStates";

/**
 * Plugins → Browse (plan 51): one catalogue for skills and MCP servers, with
 * one search, the six group tabs and the Filter menu (all kept in the URL).
 * While both kinds are on the page, each shows a short shelf with "Show all".
 * A kind listed alone (a Type filter, "Show all", a group or need only MCP
 * servers meet, or a search only one kind answers) is paged instead, with
 * the page in the URL; skills page on the server, MCP cards here. An MCP card
 * opens the server's own page; a skill row opens in place.
 */
export default function BrowseView({
  pmcp,
  compact,
  mySkillIds,
  onAddSkill,
  onOpenServer,
  onNewServer,
  onCreateSkill,
}: {
  pmcp: PluginsMcp;
  compact: boolean;
  /** The ids of the skills already in the user's list. */
  mySkillIds: ReadonlySet<string>;
  /** Resolves true when the skill landed in the list. */
  onAddSkill?: (sourceId: string, skillId: string) => Promise<boolean>;
  onOpenServer: (serverId: string) => void;
  onNewServer: () => void;
  /** Open the skill builder with this name filled in. */
  onCreateSkill: (name: string) => void;
}) {
  const { query, setQuery, filter, setFilter, clearAll, page, setPage } = useBrowseState();
  const cardMotion = useRowMotion(0.03);
  const reduceMotion = useReducedMotion();
  const listTopRef = useRef<HTMLDivElement>(null);
  const pageSize = PAGE_SIZE[compact ? "phone" : "desktop"];
  const narrowed = Boolean(query.trim()) || filterCount(filter) > 0 || filter.group !== "all";

  const entries = useMemo(() => pmcp.mcp.data?.catalogue ?? [], [pmcp.mcp.data]);
  const servers = useMemo(() => filterEntries(entries, query, filter), [entries, query, filter]);
  // Skills alone: the Type filter says so, or the search left no MCP server.
  // Known from the MCP list alone, so the skill request can ask for the right page at once.
  const skillsAlone =
    skillsShown(filter) && (filter.kind === "skill" || (narrowed && Boolean(pmcp.mcp.data) && servers.length === 0));
  const catalog = useCatalogueSearch(
    query,
    skillsAlone ? pageSize.skill : SHELF_SIZE.skill,
    skillsAlone ? (page - 1) * pageSize.skill : 0,
  );
  const skills = useMemo(() => filterSkills(catalog.results, filter, mySkillIds), [catalog.results, filter, mySkillIds]);
  const counts = filterCounts(entries, catalog.remoteEnabled ? catalog.total : 0, filter);
  const showSkills = skillsShown(filter) && catalog.remoteEnabled && (catalog.loading || catalog.error !== null || skills.length > 0);
  const skillTotal = catalog.total;
  const shown = servers.length + (showSkills ? skillTotal : 0);
  const settled = !pmcp.mcp.loading && !catalog.loading;
  // MCP servers alone: the Type filter says so, or no skill is on the page once both lists are in.
  const mcpAlone = filter.kind === "mcp" || (narrowed && settled && !showSkills);

  const pageCount = skillsAlone
    ? pageCountOf(skillTotal, pageSize.skill)
    : mcpAlone
      ? pageCountOf(servers.length, pageSize.mcp)
      : 1;
  const mcpPage = mcpAlone ? Math.min(page, pageCount) : 1;
  const shownServers = mcpAlone
    ? servers.slice((mcpPage - 1) * pageSize.mcp, mcpPage * pageSize.mcp)
    : servers.slice(0, SHELF_SIZE.mcp);
  const shownSkills = skillsAlone ? skills : skills.slice(0, SHELF_SIZE.skill);

  // A page past the end (an old link, a smaller page on a phone) moves to the last page.
  const listed = skillsAlone ? !catalog.loading && !catalog.error : mcpAlone && Boolean(pmcp.mcp.data);
  useEffect(() => {
    if (listed && page > pageCount) setPage(pageCount, { replace: true });
  }, [listed, page, pageCount, setPage]);

  /** Turn the page and bring the list's top back into view. */
  const goToPage = useCallback(
    (next: number) => {
      setPage(next);
      listTopRef.current?.scrollIntoView({ block: "start", behavior: reduceMotion ? "auto" : "smooth" });
    },
    [setPage, reduceMotion],
  );
  const pager = (label: string) => (
    <BrowsePager page={page} pageCount={pageCount} onPage={goToPage} compact={compact} label={label} />
  );

  const showAll = (kind: PluginsKind) => setFilter({ ...filter, kind });
  const showAllButton = (kind: PluginsKind, total: number, limit: number, alone: boolean) =>
    !alone && total > limit ? (
      <button
        type="button"
        onClick={() => showAll(kind)}
        className="group/all relative inline-flex h-8 shrink-0 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium text-primary transition-colors hover:bg-primary/10 focus-ring after:absolute after:-inset-1.5 after:content-['']"
      >
        Show all
        <ArrowRight className="h-3.5 w-3.5 transition-transform group-hover/all:translate-x-0.5 motion-reduce:transition-none" aria-hidden />
      </button>
    ) : null;

  return (
    <div className="space-y-8">
      <div>
        <div className="flex items-center gap-2">
          <label
            data-tour="plugins-search"
            className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border/70 bg-background px-3 transition-[border-color,box-shadow] focus-within:border-primary/55 focus-within:shadow-[0_0_0_3px_hsl(var(--primary)/0.12)]"
          >
            <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search skills and MCP servers"
              aria-label="Search the catalogue"
              className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden"
            />
            {query ? (
              <button
                type="button"
                onClick={() => setQuery("")}
                aria-label="Clear search"
                className="relative rounded-md p-0.5 text-muted-foreground hover:text-foreground focus-ring after:absolute after:-inset-2 after:content-['']"
              >
                <X className="h-3.5 w-3.5" aria-hidden />
              </button>
            ) : null}
          </label>
          <FilterControl filter={filter} onChange={setFilter} counts={counts} compact={compact} />
        </div>
        <GroupRow value={filter.group} onChange={(group) => setFilter({ ...filter, group })} />
        <FilterTokens filter={filter} onChange={setFilter} />
        {narrowed && settled ? (
          <p className="pt-3 text-xs tabular-nums text-muted-foreground" aria-live="polite">
            {shown} {shown === 1 ? "result" : "results"}
          </p>
        ) : null}
      </div>

      {/* Where a page turn scrolls back to: the top of the list shown alone. */}
      <div ref={listTopRef} aria-hidden className="-mb-8 scroll-mt-4" />

      {!pmcp.mcp.data && pmcp.mcp.error ? <McpServersError onRetry={pmcp.mcp.retry} /> : null}

      {pmcp.mcp.loading ? (
        <ul aria-busy="true" aria-label="Loading MCP servers" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {[0, 1, 2].map((card) => (
            <li key={card} className="space-y-3 rounded-2xl border border-border/70 p-4">
              <div className="flex items-center gap-3">
                <Skeleton className="h-10 w-10 rounded-xl" />
                <Skeleton className="h-3.5 w-28" />
              </div>
              <Skeleton className="h-3 w-full" />
              <Skeleton className="h-3 w-2/3" />
            </li>
          ))}
        </ul>
      ) : null}

      {servers.length ? (
        <section aria-label="MCP servers">
          <KindHeading
            kind="mcp"
            title="MCP servers"
            count={servers.length}
            description="Remote servers from their vendors, over HTTPS. Calls leave through our egress proxy."
            action={showAllButton("mcp", servers.length, SHELF_SIZE.mcp, mcpAlone)}
          />
          <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {shownServers.map((entry, index) => (
              <motion.li key={entry.id} {...cardMotion(index)}>
                <McpCard
                  entry={entry}
                  busy={pmcp.catalogueAdd.addingId === entry.id || pmcp.isConnecting(entry.id)}
                  onOpen={() => onOpenServer(entry.id)}
                  onAdd={() => pmcp.addEntry(entry)}
                />
              </motion.li>
            ))}
          </ul>
          {mcpAlone ? pager("MCP servers") : null}
        </section>
      ) : null}

      {showSkills ? (
        <SkillShelf
          heading={
            <KindHeading
              kind="skill"
              title="Skills"
              count={catalog.loading && !skills.length ? null : skillTotal}
              description="Instructions and scripts an agent loads when a task calls for them."
              action={showAllButton("skill", skillTotal, SHELF_SIZE.skill, skillsAlone)}
            />
          }
          skills={shownSkills}
          added={mySkillIds}
          loading={catalog.loading}
          error={catalog.error}
          onRetry={catalog.retry}
          onAdd={onAddSkill}
          footer={skillsAlone ? pager("Skills") : null}
        />
      ) : null}

      {settled && pmcp.mcp.data && !shown ? (
        <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
          <p className="text-sm font-semibold text-foreground">Nothing matches</p>
          <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
            Try another word or clear the filters. A server that is not listed can still be added by its URL.
          </p>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Button type="button" variant="outline" onClick={clearAll} className="h-9 rounded-full px-4 text-[13px] font-semibold">
              Clear all
            </Button>
            <Button type="button" variant="outline" onClick={onNewServer} className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold">
              <Plus aria-hidden />
              Add a server by URL
            </Button>
            {query.trim() ? (
              <Button
                type="button"
                variant="outline"
                onClick={() => onCreateSkill(query.trim())}
                className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
              >
                <Plus aria-hidden />
                Create “{query.trim()}” as a skill
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}
