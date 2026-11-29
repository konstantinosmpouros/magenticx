import { useCallback, useMemo, useState } from "react";
import { Plus, RotateCw, Search } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { CATALOG_BROWSE_LIMIT, CATALOG_RESULT_LIMIT } from "@/shared/lib/consts";
import type { CatalogueSkill, UserSkill } from "@/shared/lib/types";
import { catalogueKey } from "@/features/plugins/lib/catalogue";
import { useCatalogueSearch } from "@/features/plugins/hooks/useCatalogueSearch";
import { useCatalogueSkillDetails } from "@/features/plugins/hooks/useCatalogueSkillDetails";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { PluginsList } from "../plugins_parts/PluginsList";
import CatalogueSkillRow from "./CatalogueSkillRow";

/**
 * The Skills tab's catalogue page (`?view=catalogue`): search the trusted
 * public sources and Add a skill to your list.
 *
 * The search runs on the server (plan 30): with a query, ranked matches;
 * without, an alphabetical slice so the page is never blank. A skill already
 * in your list is shown, not hidden, with "In your skills" in place of Add —
 * hiding it would make the counts lie. A result opens in place, like one of
 * your skills, to show what you are about to trust before you add it: the
 * whole description, its provenance (source, the version an Add would pin,
 * licence) and its file tree, read on the first open. Opening adds nothing.
 * The rows share the list card of the Skills page.
 */
export default function SkillCatalogue({
  mySkills,
  onAdd,
  onCreateNamed,
}: {
  mySkills: UserSkill[];
  /** Resolves true when the skill landed in your list. */
  onAdd?: (sourceId: string, skillId: string) => Promise<boolean>;
  /** Open the builder with this name filled in (no match → make it yourself). */
  onCreateNamed: (name: string) => void;
}) {
  const rowMotion = useRowMotion(0.035);
  const [query, setQuery] = useState("");
  // Per-result in-flight state, so each Add shows its own spinner and a double
  // click adds once.
  const [adding, setAdding] = useState<Record<string, boolean>>({});
  // Which results are open. Kept across searches, so a row that comes back in
  // the next result page opens as it was left.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const details = useCatalogueSkillDetails();

  const hasQuery = query.trim().length > 0;
  const catalog = useCatalogueSearch(query, hasQuery ? CATALOG_RESULT_LIMIT : CATALOG_BROWSE_LIMIT);
  const myNames = useMemo(() => new Set(mySkills.map((s) => s.name)), [mySkills]);
  const more = Math.max(0, catalog.total - catalog.results.length);

  const toggle = useCallback(
    (skill: CatalogueSkill) => {
      const key = catalogueKey(skill);
      const willOpen = !expanded[key];
      if (willOpen) details.load(skill);
      setExpanded((prev) => ({ ...prev, [key]: willOpen }));
    },
    [expanded, details],
  );

  const add = useCallback(
    async (skill: CatalogueSkill) => {
      const key = catalogueKey(skill);
      if (!onAdd || adding[key]) return;
      setAdding((prev) => ({ ...prev, [key]: true }));
      try {
        await onAdd(skill.sourceId, skill.skillId);
      } finally {
        setAdding((prev) => {
          const next = { ...prev };
          delete next[key];
          return next;
        });
      }
    },
    [onAdd, adding],
  );

  return (
    <div className="space-y-4">
      <div className="flex items-center gap-2">
        <label className="flex h-10 min-w-0 flex-1 items-center gap-2 rounded-xl border border-border/70 bg-background px-3 transition-[border-color,box-shadow] focus-within:border-primary/55 focus-within:shadow-[0_0_0_3px_hsl(var(--primary)/0.12)]">
          <Search className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="sr-only">Search the skill catalogue</span>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search skills to add"
            className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground"
          />
        </label>
        <span
          className="shrink-0 px-1 text-[13px] tabular-nums text-muted-foreground"
          aria-live="polite"
        >
          {catalog.loading
            ? "Searching…"
            : hasQuery
              ? `${catalog.total} result${catalog.total === 1 ? "" : "s"}`
              : `${catalog.total} available`}
        </span>
      </div>

      {!catalog.remoteEnabled ? (
        <p className="rounded-[1.4rem] border border-border/70 px-5 py-6 text-sm text-muted-foreground">
          The catalogue is off on this server. You can still make your own skills.
        </p>
      ) : catalog.error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-[1.4rem] border border-border/70 px-5 py-5 text-sm text-foreground">
          Couldn't search the catalogue.
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={catalog.retry}
            className="h-8 gap-1.5 rounded-full px-3 text-xs"
          >
            <RotateCw aria-hidden />
            Try again
          </Button>
        </div>
      ) : catalog.loading && catalog.results.length === 0 ? (
        <PluginsList label="Searching the catalogue" className="[&>li]:px-5 [&>li]:py-4">
          {[0, 1, 2].map((row) => (
            <li key={row} className="space-y-2" aria-hidden>
              <div className="h-3.5 w-40 animate-pulse rounded bg-muted" />
              <div className="h-3 w-2/3 animate-pulse rounded bg-muted/70" />
            </li>
          ))}
        </PluginsList>
      ) : hasQuery && catalog.results.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-[1.4rem] border border-border/70 px-5 py-8 text-center">
          <p className="text-sm text-muted-foreground">
            No catalogue skills match “{query.trim()}”.
          </p>
          <Button
            type="button"
            variant="outline"
            onClick={() => onCreateNamed(query.trim())}
            className="h-9 gap-1.5 rounded-full px-4 text-[13px] font-semibold"
          >
            <Plus aria-hidden />
            Create “{query.trim()}” as a custom skill
          </Button>
        </div>
      ) : catalog.results.length === 0 ? (
        <p className="rounded-[1.4rem] border border-border/70 px-5 py-6 text-sm text-muted-foreground">
          The catalogue is still being indexed. Check back in a few minutes.
        </p>
      ) : (
        <div className="space-y-2">
          <PluginsList label="Catalogue results">
            {catalog.results.map((skill, index) => {
              const key = catalogueKey(skill);
              return (
                <CatalogueSkillRow
                  key={key}
                  skill={skill}
                  expanded={Boolean(expanded[key])}
                  detail={details.details[key]}
                  loadingDetail={details.isLoading(skill)}
                  detailError={details.errors[key]}
                  inList={myNames.has(skill.skillId)}
                  adding={Boolean(adding[key])}
                  onToggle={() => toggle(skill)}
                  onRetry={() => details.load(skill)}
                  onAdd={onAdd ? () => void add(skill) : undefined}
                  motionProps={rowMotion(index)}
                />
              );
            })}
          </PluginsList>
          {more > 0 ? (
            <p className="px-1 text-xs tabular-nums text-muted-foreground">+{more} more</p>
          ) : null}
        </div>
      )}
    </div>
  );
}
