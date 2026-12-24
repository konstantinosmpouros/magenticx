import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ChevronRight, Plus } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { McpServerTile } from "@/shared/ui/McpServerTile";
import type { CatalogueSkill, McpCatalogueEntry, McpServer, UserSkill } from "@/shared/lib/types";
import { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import { useCatalogueSearch } from "@/features/plugins/hooks/useCatalogueSearch";
import { useSkillSections } from "@/features/plugins/hooks/useSkillSections";
import type { PluginsMcp } from "@/features/plugins/hooks/usePluginsMcp";
import { useFitPageSize } from "@/features/plugins/hooks/useFitPageSize";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import {
  PAGED_ROWS,
  SECTION_ROWS,
  connectorSections,
  entriesOfKind,
  laterEntries,
  filterCount,
  filterEntries,
  filterMySkills,
  filterServers,
  filterSkills,
  mcpSections,
  ownServers,
  ownSkills,
  pageCountOf,
  sectionTitle,
  serversOfKind,
  skillSectionTitle,
  skillsMeetNeed,
} from "@/features/plugins/lib/browse";
import { catalogueKey } from "@/features/plugins/lib/catalogue";
import { serversNeedingYou } from "@/features/plugins/lib/mcpServers";
import { PLUGINS_PANEL_ID, kindTabId } from "@/features/plugins/lib/tabs";
import { AddMark } from "./browse_parts/AddMark";
import { BrowsePager } from "./browse_parts/BrowsePager";
import { FilterTokens } from "./browse_parts/FilterTokens";
import { FitFrame } from "./browse_parts/FitFrame";
import { InstalledMark } from "./browse_parts/InstalledMark";
import { NeedsLine } from "./browse_parts/NeedsLine";
import { RowSkeletons } from "./browse_parts/RowSkeletons";
import { McpServersError } from "./mcp_parts/McpServersStates";
import { ConnectorRow } from "./installed_parts/ConnectorRow";
import { ConnectorsLater } from "./plugins_parts/ConnectorsLater";
import { KindTabs } from "./plugins_parts/KindTabs";
import { PluginRow, RowGrid } from "./plugins_parts/PluginRow";
import { SkillTile } from "./plugins_parts/SkillTile";

/**
 * The Plugins list with everything in it (or only what is not installed):
 * the kind tabs (MCP servers · Skills · Connectors), and under MCP servers a
 * run of sections — "New & noteworthy", then one per group — each a
 * two-column list of compact rows (logo, name, one line, and a quiet + or
 * "✓ Installed"). What the user added that no catalogue lists (a server by
 * its URL, a skill of their own) leads as "Added by you", and one line says
 * when an installed server needs them. The Connectors tab is drawn the same way
 * from the services signed in to with an account (plan 53), led by "Your
 * accounts" with a switch each. A section's › opens its full list; the
 * header's search narrows the tab into one result list. A full list is paged
 * to fit the screen: it fills the space above a pinned page row, a page holds
 * the rows that fit, and the page is in the URL. Skills are a server-side
 * search of over a thousand: their tab is sections too (the server decides
 * each skill's section, `useSkillSections`), a section's › pages that section
 * on the server, and a search or a filter narrows the tab to one paged list.
 * A row opens the server's or the skill's own page. With the filter on
 * Installed the page shows `InstalledView` instead.
 */
export default function BrowseView({
  pmcp,
  compact,
  mySkills,
  onAddSkill,
  onOpenServer,
  onOpenSkill,
  onOpenMySkill,
  onNewServer,
  onCreateSkill,
}: {
  pmcp: PluginsMcp;
  compact: boolean;
  /** The user's skills, to mark what is installed and to list their own. */
  mySkills: readonly UserSkill[];
  /** Resolves true when the skill landed in the list. */
  onAddSkill?: (sourceId: string, skillId: string) => Promise<boolean>;
  onOpenServer: (serverId: string) => void;
  onOpenSkill: (skill: CatalogueSkill) => void;
  /** Open one of the user's skills by its name. */
  onOpenMySkill: (name: string) => void;
  onNewServer: () => void;
  /** Open the skill builder with this name filled in. */
  onCreateSkill: (name: string) => void;
}) {
  const { t } = useTranslation("plugins");
  const { query, filter, setFilter, kind, setKind, section, setSection, clearAll, page, setPage } =
    useBrowseState();
  const rowMotion = useRowMotion(0.025);
  const [addingSkills, setAddingSkills] = useState<ReadonlySet<string>>(new Set());
  const mySkillIds = useMemo(() => new Set(mySkills.map((skill) => skill.name)), [mySkills]);
  // Only a search swaps the sections for one results list. A filter keeps the
  // sectioned layout and just thins each section (an emptied section drops out).
  const narrowed = Boolean(query.trim());

  const catalogue = useMemo(() => pmcp.mcp.data?.catalogue ?? [], [pmcp.mcp.data]);
  // MCP servers and connectors are drawn alike, from the open tab's part of the catalogue.
  const entries = useMemo(() => entriesOfKind(catalogue, kind), [catalogue, kind]);
  const servers = useMemo(() => filterEntries(entries, query, filter), [entries, query, filter]);
  const sections = useMemo(
    () => (kind === "connector" ? connectorSections : mcpSections)(filterEntries(entries, "", filter)),
    [entries, filter, kind],
  );
  const installed = useMemo(() => pmcp.mcp.data?.servers ?? [], [pmcp.mcp.data]);
  const needing = useMemo(() => serversNeedingYou(installed).map((item) => item.server), [installed]);
  const needingMcp = useMemo(() => serversOfKind(needing, "mcp"), [needing]);
  const needsYou = (serverId: string | null) => needing.some((server) => server.id === serverId || server.catalogueId === serverId);
  const openSection = narrowed ? null : (sections.find((item) => item.id === section) ?? null);
  // The servers listed whole: a search's or filter's results, or one section's.
  const mcpList = kind === "skill" ? null : narrowed ? servers : (openSection?.entries ?? null);

  const fit = useFitPageSize<HTMLDivElement>(
    PAGED_ROWS.rowHeight,
    PAGED_ROWS.minRows,
    `${kind}:${page}:${mcpList?.length ?? 0}`,
  );
  const size = fit.size ?? PAGED_ROWS.minRows;
  // Skills: a search or a filter narrows to one paged list; else the sections,
  // or one section's full list (paged on the server).
  const skillNarrowed = narrowed || filterCount(filter) > 0;
  const skillSection = kind === "skill" && !skillNarrowed && skillSectionTitle(section) ? section : null;
  const skillList = kind === "skill" && (skillNarrowed || skillSection !== null);
  const skillSections = useSkillSections(kind === "skill" && !skillList, SECTION_ROWS);
  // Off the list the search still runs, one row long, for the Skills tab's match count.
  const catalog = useCatalogueSearch(
    query,
    skillList ? size : 1,
    skillList ? (page - 1) * size : 0,
    skillSection,
  );
  const skillTotal = catalog.remoteEnabled && skillsMeetNeed(filter) ? catalog.total : 0;
  const skills = useMemo(
    () => filterSkills(catalog.results, filter, mySkillIds),
    [catalog.results, filter, mySkillIds],
  );

  // What the user added themselves, which no catalogue lists; not while one section is open.
  const showOwn = filter.show === "all" && !openSection && !skillSection;
  const myServers = showOwn && kind === "mcp" ? filterServers(ownServers(installed), entries, query, filter.need) : [];
  // A connector's account; a search marks the connected ones in its results instead.
  const accounts = showOwn && kind === "connector" && !narrowed ? serversOfKind(installed, "connector") : [];
  const madeSkills = showOwn && kind === "skill" ? filterMySkills(ownSkills(mySkills), query, filter.need) : [];
  // The kind tabs' match counts while searching: each kind's own part, whichever tab is open.
  const matchesOf = (of: "mcp" | "connector") => filterEntries(entriesOfKind(catalogue, of), query, filter).length;
  const ownMatches = filter.show === "all" ? filterServers(ownServers(installed), catalogue, query, filter.need).length : 0;
  const ownSkillMatches = filter.show === "all" ? filterMySkills(ownSkills(mySkills), query, filter.need).length : 0;
  const hasOwn = myServers.length + madeSkills.length > 0;
  // Only the user's own matched the search: it stands alone, with no empty result list under it.
  const ownOnly = hasOwn && narrowed;
  const showInstalled = () => setFilter({ ...filter, show: "installed" });

  const pageCount = skillList
    ? pageCountOf(skillTotal, size)
    : mcpList
      ? pageCountOf(mcpList.length, size)
      : 1;

  // A page past the end (an old link, or a resize that made pages bigger) moves to the last page.
  const listed = kind === "skill" ? skillList && !catalog.loading && !catalog.error : Boolean(mcpList && pmcp.mcp.data);
  useEffect(() => {
    if (listed && page > pageCount) setPage(pageCount, { replace: true });
  }, [listed, page, pageCount, setPage]);

  const addSkill = useCallback(
    async (skill: CatalogueSkill) => {
      if (!onAddSkill) return;
      const key = catalogueKey(skill);
      setAddingSkills((current) => new Set(current).add(key));
      try {
        await onAddSkill(skill.sourceId, skill.skillId);
      } finally {
        setAddingSkills((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [onAddSkill],
  );

  const serverRow = (entry: McpCatalogueEntry, index: number) => (
    <PluginRow
      key={entry.id}
      tile={<McpServerTile host={entry.logoHost} name={entry.name} size="lg" />}
      name={entry.name}
      line={entry.description}
      onOpen={() => onOpenServer(entry.id)}
      motionProps={rowMotion(index)}
      end={
        entry.added ? (
          <InstalledMark
            connected={kind === "connector"}
            needsYou={needsYou(entry.addedServerId ?? entry.id)}
            title={entry.addedByUrl ? t("browse.addedByUrl", { name: entry.name }) : undefined}
          />
        ) : (
          <AddMark
            busy={pmcp.catalogueAdd.addingId === entry.id || pmcp.isConnecting(entry.id)}
            label={
              entry.authType === "oauth"
                ? t("browse.connectName", { name: entry.name })
                : t("browse.addName", { name: entry.name })
            }
            onAdd={() => pmcp.addEntry(entry)}
          />
        )
      }
    />
  );

  const skillRow = (skill: CatalogueSkill, index: number) => (
    <PluginRow
      key={catalogueKey(skill)}
      tile={<SkillTile />}
      name={skill.name}
      line={skill.description}
      onOpen={() => onOpenSkill(skill)}
      motionProps={rowMotion(index)}
      end={
        mySkillIds.has(skill.skillId) ? (
          <InstalledMark />
        ) : onAddSkill ? (
          <AddMark
            busy={addingSkills.has(catalogueKey(skill))}
            label={t("browse.addName", { name: skill.name })}
            onAdd={() => void addSkill(skill)}
          />
        ) : null
      }
    />
  );

  const ownServerRow = (server: McpServer, index: number) => (
    <PluginRow
      key={server.id}
      tile={<McpServerTile host={server.logoHost} name={server.name} size="lg" />}
      name={server.name}
      line={server.url}
      onOpen={() => onOpenServer(server.id)}
      motionProps={rowMotion(index)}
      end={<InstalledMark needsYou={needsYou(server.id)} />}
    />
  );

  const ownSkillRow = (skill: UserSkill, index: number) => (
    <PluginRow
      key={skill.name}
      tile={<SkillTile />}
      name={skill.name}
      line={skill.description}
      onOpen={() => onOpenMySkill(skill.name)}
      motionProps={rowMotion(index)}
      end={<InstalledMark />}
    />
  );

  /** A full list's heading: a back arrow out of an open section, the title and how many. */
  const listHeading = (title: string, count: number | null, back: boolean) => (
    <div className="mb-3 flex items-center gap-1">
      {back ? (
        <button
          type="button"
          onClick={() => setSection(null)}
          aria-label={t("browse.backToSections")}
          className="-ml-2 grid h-8 w-8 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-[hsl(var(--hover-surface))] hover:text-foreground focus-ring [@media(pointer:coarse)]:size-11"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden />
        </button>
      ) : null}
      <h2 className="text-[17px] font-semibold tracking-tight text-foreground">{title}</h2>
      {count !== null ? <span className="ml-1.5 text-sm tabular-nums text-muted-foreground">{count}</span> : null}
    </div>
  );

  const framed = (label: string, rows: ReactNode) => (
    <FitFrame
      listRef={fit.ref}
      pager={<BrowsePager page={page} pageCount={pageCount} onPage={setPage} compact={compact} label={label} />}
    >
      <RowGrid label={label}>{rows}</RowGrid>
    </FitFrame>
  );

  const resultsTitle = query.trim() ? t("browse.resultsFor", { query: query.trim() }) : t("browse.results");

  const nothing = (
    <div className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center">
      <p className="text-sm font-semibold text-foreground">{t("browse.nothingTitle")}</p>
      <p className="mx-auto mt-1 max-w-sm text-[13px] text-muted-foreground">
        {kind === "mcp"
          ? t("browse.nothingMcp")
          : t("browse.nothing")}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2">
        <Button type="button" variant="outline" onClick={clearAll} className="h-9 rounded-full px-4 text-[13px] font-semibold">
          {t("browse.clearAll")}
        </Button>
        {kind === "mcp" ? (
          <Button
            type="button"
            variant="outline"
            onClick={onNewServer}
            className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
          >
            <Plus aria-hidden />
            {t("browse.addByUrl")}
          </Button>
        ) : null}
        {kind === "skill" && query.trim() ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => onCreateSkill(query.trim())}
            className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
          >
            <Plus aria-hidden />
            {t("browse.createSkill", { name: query.trim() })}
          </Button>
        ) : null}
      </div>
    </div>
  );

  const mcpBody = () => {
    if (!pmcp.mcp.data) {
      return pmcp.mcp.loading ? (
        <RowGrid label={t("browse.loadingServers")}>
          <RowSkeletons />
        </RowGrid>
      ) : (
        <McpServersError onRetry={pmcp.mcp.retry} />
      );
    }
    if (mcpList) {
      if (ownOnly && !mcpList.length) return null;
      const label = narrowed ? t("browse.results") : sectionTitle(kind, openSection?.id ?? "featured");
      return (
        <section aria-label={label}>
          {listHeading(narrowed ? resultsTitle : label, mcpList.length, !narrowed)}
          {mcpList.length
            ? framed(label, mcpList.slice((page - 1) * size, page * size).map(serverRow))
            : nothing}
        </section>
      );
    }
    if (!sections.length) return nothing;
    return (
      <div className="space-y-9">
        {sections.map((item) => {
          const title = sectionTitle(kind, item.id);
          return (
            <section key={item.id} aria-label={title}>
              {sectionHeading(title, () => setSection(item.id))}
              <RowGrid label={title}>{item.entries.slice(0, SECTION_ROWS).map(serverRow)}</RowGrid>
            </section>
          );
        })}
      </div>
    );
  };

  /** A section's heading on the main view: its title, a › that opens its full list. */
  const sectionHeading = (title: string, onOpen: () => void) => (
    <h2 className="mb-2">
      <button
        type="button"
        onClick={onOpen}
        className="group/h -ml-1 inline-flex items-center gap-0.5 rounded-lg px-1 text-[17px] font-semibold tracking-tight text-foreground focus-ring"
      >
        {title}
        <ChevronRight
          className="h-[18px] w-[18px] text-muted-foreground transition-transform group-hover/h:translate-x-0.5 group-hover/h:text-foreground motion-reduce:transition-none"
          aria-hidden
        />
      </button>
    </h2>
  );

  const skillsOff = (
    <p className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center text-[13px] text-muted-foreground">
      {t("browse.skillsOff")}
    </p>
  );

  const skillSectionsBody = () => {
    if (!skillSections.remoteEnabled) return skillsOff;
    if (skillSections.error) {
      return <McpServersError onRetry={skillSections.retry} message={t("browse.skillsLoadFailed")} />;
    }
    if (!skillSections.sections) {
      return (
        <RowGrid label={t("browse.loadingSkills")}>
          <RowSkeletons />
        </RowGrid>
      );
    }
    if (!skillSections.sections.length) return nothing;
    return (
      <div className="space-y-9">
        {skillSections.sections.map((item) => {
          const title = t(`skillSections.${item.id}`);
          return (
            <section key={item.id} aria-label={title}>
              {sectionHeading(title, () => setSection(item.id))}
              <RowGrid label={title}>{item.skills.slice(0, SECTION_ROWS).map(skillRow)}</RowGrid>
            </section>
          );
        })}
      </div>
    );
  };

  const skillBody = () => {
    if (!skillList) return skillSectionsBody();
    if (!catalog.remoteEnabled) return skillsOff;
    const sectionLabel = skillSectionTitle(skillSection);
    const title = narrowed ? resultsTitle : (sectionLabel ?? t("browse.results"));
    const back = sectionLabel !== null;
    if (catalog.error) {
      return (
        <section aria-label={sectionLabel ?? t("kinds.skill")}>
          {listHeading(title, null, back)}
          <McpServersError onRetry={catalog.retry} message={t("browse.skillsSearchFailed")} />
        </section>
      );
    }
    const firstLoad = catalog.loading && !skills.length;
    if (ownOnly && !firstLoad && !skills.length) return null;
    return (
      <section aria-label={sectionLabel ?? t("kinds.skill")}>
        {listHeading(title, firstLoad ? null : skillTotal, back)}
        {firstLoad || skills.length
          ? framed(sectionLabel ?? t("kinds.skill"), firstLoad ? <RowSkeletons count={size} /> : skills.map(skillRow))
          : nothing}
      </section>
    );
  };

  /** "Added by you": the first rows, and a › to everything installed when there are more. */
  const ownSection = () => {
    if (!hasOwn) return null;
    const title = t("browse.own");
    const more = myServers.length + madeSkills.length > SECTION_ROWS;
    return (
      <section aria-label={title} className="mb-9">
        {more ? (
          sectionHeading(title, showInstalled)
        ) : (
          <h2 className="mb-2 text-[17px] font-semibold tracking-tight text-foreground">{title}</h2>
        )}
        <RowGrid label={title}>
          {myServers.slice(0, SECTION_ROWS).map(ownServerRow)}
          {madeSkills.slice(0, SECTION_ROWS).map(ownSkillRow)}
        </RowGrid>
      </section>
    );
  };

  /** "Your accounts": every connector the user signed in to, each with its switch. */
  const accountsSection = () => {
    if (!accounts.length) return null;
    const title = t("connectors.accounts");
    return (
      <section aria-label={title} className="mb-9">
        <h2 className="mb-2 text-[17px] font-semibold tracking-tight text-foreground">{title}</h2>
        <RowGrid label={title}>
          {accounts.map((server, index) => (
            <ConnectorRow
              key={server.id}
              server={server}
              onOpen={() => onOpenServer(server.id)}
              motionProps={rowMotion(index)}
            />
          ))}
        </RowGrid>
      </section>
    );
  };

  return (
    <div>
      <KindTabs
        value={kind}
        counts={
          narrowed
            ? {
                mcp: matchesOf("mcp") + ownMatches,
                skill: skillTotal + ownSkillMatches,
                connector: matchesOf("connector"),
              }
            : null
        }
        attention={{ mcp: needingMcp.length, connector: needing.length - needingMcp.length }}
        onChange={setKind}
      />
      <div id={PLUGINS_PANEL_ID} role="tabpanel" aria-labelledby={kindTabId(kind)} className="pt-6">
        <FilterTokens filter={filter} onChange={setFilter} />
        {kind === "mcp" && needingMcp.length && filterCount(filter) === 0 && !narrowed && !openSection ? (
          <NeedsLine servers={needingMcp} onShow={showInstalled} />
        ) : null}
        {ownSection()}
        {accountsSection()}
        {kind === "skill" ? skillBody() : mcpBody()}
        {kind === "connector" && !narrowed && !openSection && pmcp.mcp.data ? <ConnectorsLater entries={laterEntries(catalogue)} onOpen={onOpenServer} /> : null}
      </div>
    </div>
  );
}
