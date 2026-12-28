import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import type { CatalogueSkill, SkillSection } from "@/shared/lib/types";
import type { PlatformSkillsState } from "@/shared/hooks/usePlatformSkills";
import type { useBrowseState } from "@/features/plugins/hooks/useBrowseState";
import { useCatalogueSearch } from "@/features/plugins/hooks/useCatalogueSearch";
import { useFitPageSize } from "@/features/plugins/hooks/useFitPageSize";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { useSkillSections } from "@/features/plugins/hooks/useSkillSections";
import {
  PAGED_ROWS,
  SKILL_SECTION_FETCH,
  pageCountOf,
  shownRows,
  skillSectionTitle,
  yourSkills,
  type YourSkill,
} from "@/features/plugins/lib/browse";
import { builtInLine, builtInName } from "@/features/plugins/lib/builtInSkills";
import { catalogueKey } from "@/features/plugins/lib/catalogue";
import { BUILT_IN_SOURCE } from "@/features/plugins/lib/routes";
import type { SkillLibrary } from "@/features/plugins/lib/skillLibrary";
import { AddMark } from "./browse_parts/AddMark";
import { BrowsePager } from "./browse_parts/BrowsePager";
import { FitFrame } from "./browse_parts/FitFrame";
import { RowSkeletons } from "./browse_parts/RowSkeletons";
import { McpServersError } from "./mcp_parts/McpServersStates";
import { BrowseHeading, ListHeading, ListSection } from "./plugins_parts/ListSection";
import { NothingMatches } from "./plugins_parts/NothingMatches";
import { PluginRow, RowEnd, RowGrid } from "./plugins_parts/PluginRow";
import { SkillTile } from "./plugins_parts/SkillTile";

/**
 * The Skills tab (plan 58), laid out like Connectors: "Your skills" on top —
 * the user's own, then the ones that ship with the app — and Browse under them
 * by category. The catalogue holds over a thousand and is searched on the
 * server, so one category whole and a search's results are paged to fit the
 * screen; what the user already has is taken out of them here.
 */
export function SkillsList({
  library,
  platform,
  compact,
  browse,
  onOpen,
  onCreate,
}: {
  library: SkillLibrary;
  platform: PlatformSkillsState;
  compact: boolean;
  browse: ReturnType<typeof useBrowseState>;
  /** Open a skill's page: the user's by name, another with its source. */
  onOpen: (skillId: string, sourceId?: string) => void;
  /** Open the skill builder with this name filled in. */
  onCreate: (name: string) => void;
}) {
  const { t } = useTranslation("plugins");
  const { query, setQuery, section, setSection, page, setPage } = browse;
  const rowMotion = useRowMotion(0.025);
  const { mySkills, onAddRemoteSkillToPool: onAdd } = library;
  const [adding, setAdding] = useState<ReadonlySet<string>>(new Set());
  const searching = Boolean(query.trim());
  const category = !searching && section && section !== "yours" ? (section as SkillSection) : null;
  // One list read from the server page by page: a search's results, or one category whole.
  const paged = searching || category !== null;

  const mine = useMemo(() => yourSkills(mySkills, platform.skills, query), [mySkills, platform.skills, query]);
  const have = useMemo(() => new Set(mySkills.map((skill) => skill.name)), [mySkills]);
  const others = (skills: readonly CatalogueSkill[]) => skills.filter((skill) => !have.has(skill.skillId));

  const fit = useFitPageSize<HTMLDivElement>(PAGED_ROWS.rowHeight, PAGED_ROWS.minRows, `${page}:${paged}`);
  const size = fit.size ?? PAGED_ROWS.minRows;
  const sections = useSkillSections(!paged && section === null, SKILL_SECTION_FETCH);
  const found = useCatalogueSearch(query, paged ? size : 1, paged ? (page - 1) * size : 0, category);
  const pageCount = pageCountOf(found.total, size);

  // A page past the end (an old link, or a resize that made pages bigger) moves to the last page.
  const settled = paged && !found.loading && !found.error;
  useEffect(() => {
    if (settled && page > pageCount) setPage(pageCount, { replace: true });
  }, [settled, page, pageCount, setPage]);

  const add = useCallback(
    async (skill: CatalogueSkill) => {
      if (!onAdd) return;
      const key = catalogueKey(skill);
      setAdding((current) => new Set(current).add(key));
      try {
        await onAdd(skill.sourceId, skill.skillId);
      } finally {
        setAdding((current) => {
          const next = new Set(current);
          next.delete(key);
          return next;
        });
      }
    },
    [onAdd],
  );

  const mineRow = ({ builtIn, skill }: YourSkill, index: number) => (
    <PluginRow
      key={`${builtIn}-${skill.name}`}
      tile={<SkillTile source={builtIn ? skill.sourceLabel : skill.provenance?.sourceId} />}
      name={builtIn ? builtInName(skill.name) : skill.name}
      line={builtIn ? builtInLine(skill) : skill.description}
      onOpen={() => (builtIn ? onOpen(skill.name, BUILT_IN_SOURCE) : onOpen(skill.name))}
      motionProps={rowMotion(index)}
      end={<RowEnd />}
    />
  );
  const otherRow = (skill: CatalogueSkill, index: number) => (
    <PluginRow
      key={catalogueKey(skill)}
      tile={<SkillTile source={skill.sourceId} />}
      name={skill.name}
      line={skill.description}
      onOpen={() => onOpen(skill.skillId, skill.sourceId)}
      motionProps={rowMotion(index)}
      end={
        onAdd ? (
          <AddMark
            busy={adding.has(catalogueKey(skill))}
            label={t("browse.addName", { name: skill.name })}
            onAdd={() => void add(skill)}
          />
        ) : null
      }
    />
  );

  const yours = t("yours.title.skill");
  const loadingMine = library.loading && !mySkills.length;
  const off = (
    <p className="rounded-[1.4rem] border border-dashed border-border/70 px-6 py-14 text-center text-[13px] text-muted-foreground">
      {t("browse.skillsOff")}
    </p>
  );

  /** The rows of a page read from the server, over its pinned page row. */
  const pagedRows = (label: string) => {
    if (found.error) return <McpServersError onRetry={found.retry} message={t("browse.skillsSearchFailed")} />;
    const firstLoad = found.loading && !found.results.length;
    return (
      <FitFrame
        listRef={fit.ref}
        pager={<BrowsePager page={page} pageCount={pageCount} onPage={setPage} compact={compact} label={label} />}
      >
        <RowGrid label={label}>{firstLoad ? <RowSkeletons count={size} /> : others(found.results).map(otherRow)}</RowGrid>
      </FitFrame>
    );
  };
  // On one page the rows on screen are the truth: what the user already has was taken out.
  const foundCount =
    found.loading && !found.results.length ? null : pageCount === 1 ? others(found.results).length : found.total;

  if (searching) {
    const nothing = !found.error && foundCount === 0;
    if (!mine.length && nothing) {
      return (
        <NothingMatches
          body={t("browse.nothing")}
          onClear={() => setQuery("")}
          action={{ label: t("browse.createSkill", { name: query.trim() }), onClick: () => onCreate(query.trim()) }}
        />
      );
    }
    return (
      <>
        {mine.length && page === 1 ? (
          <ListSection title={yours} total={mine.length} lead>
            <RowGrid label={yours}>{mine.map(mineRow)}</RowGrid>
          </ListSection>
        ) : null}
        {found.remoteEnabled && !nothing ? (
          <section aria-label={t("browse.title")}>
            <ListHeading title={t("browse.title")} count={foundCount} />
            {pagedRows(t("browse.title"))}
          </section>
        ) : null}
      </>
    );
  }

  const back = { label: t("kinds.skill"), onBack: () => setSection(null) };
  if (category) {
    const title = skillSectionTitle(category);
    return (
      <section aria-label={title}>
        <ListHeading title={title} count={foundCount} back={back} />
        {found.remoteEnabled ? pagedRows(title) : off}
      </section>
    );
  }
  if (section === "yours") {
    return (
      <section aria-label={yours}>
        <ListHeading title={yours} count={mine.length} back={back} />
        <RowGrid label={yours}>{loadingMine ? <RowSkeletons count={2} /> : mine.map(mineRow)}</RowGrid>
      </section>
    );
  }

  const shown = shownRows(compact);
  const browseBody = () => {
    if (!sections.remoteEnabled) return off;
    if (sections.error) return <McpServersError onRetry={sections.retry} message={t("browse.skillsLoadFailed")} />;
    if (!sections.sections) {
      return (
        <RowGrid label={t("browse.loadingSkills")}>
          <RowSkeletons />
        </RowGrid>
      );
    }
    return sections.sections.map((item) => {
      const rows = others(item.skills);
      if (!rows.length) return null;
      const title = skillSectionTitle(item.id);
      return (
        <ListSection
          key={item.id}
          title={title}
          total={item.total}
          onSeeAll={item.total > shown ? () => setSection(item.id) : undefined}
        >
          <RowGrid label={title}>{rows.slice(0, shown).map(otherRow)}</RowGrid>
        </ListSection>
      );
    });
  };
  return (
    <>
      <ListSection title={yours} total={mine.length} lead onSeeAll={mine.length > shown ? () => setSection("yours") : undefined}>
        {loadingMine ? (
          <RowGrid label={yours}>
            <RowSkeletons count={2} />
          </RowGrid>
        ) : mine.length ? (
          <RowGrid label={yours}>{mine.slice(0, shown).map(mineRow)}</RowGrid>
        ) : (
          <p className="text-[13px] text-muted-foreground">{t("yours.empty.skill")}</p>
        )}
      </ListSection>
      <BrowseHeading />
      {browseBody()}
    </>
  );
}
