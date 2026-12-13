import { useCallback, useState, type ReactNode } from "react";
import { RotateCw } from "lucide-react";

import { Button } from "@/shared/ui/button";
import type { CatalogueSkill } from "@/shared/lib/types";
import { catalogueKey } from "@/features/plugins/lib/catalogue";
import { useCatalogueSkillDetails } from "@/features/plugins/hooks/useCatalogueSkillDetails";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { PluginsList } from "../plugins_parts/PluginsList";
import CatalogueSkillRow from "../skills_parts/CatalogueSkillRow";

/**
 * Browse's skills (plan 51): the catalogue's skill rows, unchanged — a row
 * opens in place to show what you are about to trust (the whole description,
 * where it comes from, its files, read on the first open), and Add sits on
 * the row. A skill already in your list says so instead of Add. The search
 * itself runs on the server (`useCatalogueSearch`, owned by Browse), and so
 * does paging: Browse passes one page of rows and its page row as `footer`.
 */
export function SkillShelf({
  heading,
  skills,
  added,
  loading,
  error,
  onRetry,
  onAdd,
  footer,
}: {
  heading: ReactNode;
  skills: readonly CatalogueSkill[];
  /** The ids of the skills in your list. */
  added: ReadonlySet<string>;
  loading: boolean;
  error: string | null;
  onRetry: () => void;
  /** Resolves true when the skill landed in your list; absent when skills cannot be added. */
  onAdd?: (sourceId: string, skillId: string) => Promise<boolean>;
  /** Drawn under the rows: Browse's page row when skills are listed alone. */
  footer?: ReactNode;
}) {
  const rowMotion = useRowMotion(0.035);
  // Per-row in-flight state, so each Add shows its own spinner and a double click adds once.
  const [adding, setAdding] = useState<Record<string, boolean>>({});
  // Which rows are open; kept across searches, so a row that comes back opens as it was left.
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const details = useCatalogueSkillDetails();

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
    <section aria-label="Skills">
      {heading}
      {error ? (
        <div className="flex flex-wrap items-center gap-3 rounded-[1.4rem] border border-border/70 px-5 py-5 text-sm text-foreground">
          Couldn&apos;t search the skills.
          <Button type="button" size="sm" variant="outline" onClick={onRetry} className="h-8 gap-1.5 rounded-full px-3 text-xs">
            <RotateCw aria-hidden />
            Try again
          </Button>
        </div>
      ) : loading && skills.length === 0 ? (
        <PluginsList label="Searching the skills" className="[&>li]:px-5 [&>li]:py-4">
          {[0, 1, 2].map((row) => (
            <li key={row} className="space-y-2" aria-hidden>
              <div className="h-3.5 w-40 animate-pulse rounded bg-muted" />
              <div className="h-3 w-2/3 animate-pulse rounded bg-muted/70" />
            </li>
          ))}
        </PluginsList>
      ) : (
        <div aria-busy={loading || undefined}>
          <PluginsList label="Skills to add">
            {skills.map((skill, index) => {
              const key = catalogueKey(skill);
              return (
                <CatalogueSkillRow
                  key={key}
                  skill={skill}
                  expanded={Boolean(expanded[key])}
                  detail={details.details[key]}
                  loadingDetail={details.isLoading(skill)}
                  detailError={details.errors[key]}
                  inList={added.has(skill.skillId)}
                  adding={Boolean(adding[key])}
                  onToggle={() => toggle(skill)}
                  onRetry={() => details.load(skill)}
                  onAdd={onAdd ? () => void add(skill) : undefined}
                  motionProps={rowMotion(index)}
                />
              );
            })}
          </PluginsList>
          {footer}
        </div>
      )}
    </section>
  );
}
