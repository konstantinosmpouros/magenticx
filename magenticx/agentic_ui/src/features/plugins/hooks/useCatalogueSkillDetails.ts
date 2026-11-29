import { useCallback, useRef, useState } from "react";

import { getCatalogueSkillDetail } from "@/shared/lib/api";
import type { CatalogueSkill, CatalogueSkillDetail } from "@/shared/lib/types";
import { catalogueKey } from "@/features/plugins/lib/catalogue";

// The catalogue page's opened rows: a result's SKILL.md and file tree, read
// on demand so you can inspect a skill before adding it. Read-only — opening
// never adds.
//
// - loaded lazily, on a row's first open, then kept for the visit (the server
//   pins the version the row shows, so the files cannot change under it);
// - two quick opens of one row fetch once;
// - a failure is kept per row for an inline retry, never a toast.

export type CatalogueSkillDetailsState = {
  /** Loaded details, by `catalogueKey`. */
  details: Record<string, CatalogueSkillDetail>;
  /** The last failure per row, by `catalogueKey`; cleared on the next load. */
  errors: Record<string, string>;
  isLoading: (skill: CatalogueSkill) => boolean;
  /** Load a row's detail (a no-op when loaded or already loading). */
  load: (skill: CatalogueSkill) => void;
};

export function useCatalogueSkillDetails(): CatalogueSkillDetailsState {
  const [details, setDetails] = useState<Record<string, CatalogueSkillDetail>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState<Set<string>>(new Set());
  // Synchronous guards: state updates land a render later, so two opens in
  // one tick would both see "not loaded" without these.
  const inFlightRef = useRef<Set<string>>(new Set());
  const detailsRef = useRef<Record<string, CatalogueSkillDetail>>({});

  const load = useCallback((skill: CatalogueSkill) => {
    const key = catalogueKey(skill);
    if (detailsRef.current[key] || inFlightRef.current.has(key)) return;
    inFlightRef.current.add(key);
    setLoading(new Set(inFlightRef.current));
    setErrors((prev) => {
      if (!(key in prev)) return prev;
      const { [key]: _cleared, ...rest } = prev;
      return rest;
    });
    getCatalogueSkillDetail(skill.sourceId, skill.skillId)
      .then((detail) => {
        detailsRef.current = { ...detailsRef.current, [key]: detail };
        setDetails(detailsRef.current);
      })
      .catch((err: unknown) => {
        setErrors((prev) => ({
          ...prev,
          [key]: err instanceof Error ? err.message : "Could not load the skill.",
        }));
      })
      .finally(() => {
        inFlightRef.current.delete(key);
        setLoading(new Set(inFlightRef.current));
      });
  }, []);

  const isLoading = useCallback(
    (skill: CatalogueSkill) => loading.has(catalogueKey(skill)),
    [loading],
  );

  return { details, errors, isLoading, load };
}
