import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { i18n } from "@/shared/lib/i18n";

import { getCatalogueSkillDetail } from "@/shared/lib/api";
import type { CatalogueSkillDetail, SkillFile, UserSkill, UserSkillDetail } from "@/shared/lib/types";
import type { PlatformSkillsState } from "@/shared/hooks/usePlatformSkills";
import { BUILT_IN_SOURCE } from "@/features/plugins/lib/routes";
import { builtInSkillModel, catalogueSkillModel, poolSkillModel, type SkillPageModel } from "@/features/plugins/lib/skillPage";

export type SkillPageState = {
  /** Null while the skill is still being found, or when it is nowhere (`missing`). */
  model: SkillPageModel | null;
  missing: boolean;
  /** SKILL.md and the folder, once read (null until then). */
  content: string | null;
  files: SkillFile[] | null;
  error: string | null;
  retry: () => void;
};

/**
 * Finds the skill a page names (plan 51): first in the user's list by its
 * name (its detail read through the shell's cache, which an agent's Skills
 * tab shares); with `?source=built-in` among the ones that ship with the app;
 * else in the catalogue by `?source=` and its id (read-only:
 * opening never adds; the server pins the version, so it is read once).
 * Adding it from the page moves it to the first case on the next render.
 */
export function useSkillPage({
  skillId,
  sourceId,
  mySkills,
  loadingMySkills,
  details,
  onLoadDetail,
  platform,
}: {
  skillId: string;
  sourceId: string | null;
  mySkills: readonly UserSkill[];
  loadingMySkills: boolean;
  details: Record<string, UserSkillDetail> | undefined;
  onLoadDetail?: (skillName: string) => Promise<void>;
  platform: PlatformSkillsState;
}): SkillPageState {
  const isBuiltIn = sourceId === BUILT_IN_SOURCE;
  const pool = (!isBuiltIn && mySkills.find((skill) => skill.name === skillId)) || null;
  const builtIn = (isBuiltIn && platform.skills.find((skill) => skill.name === skillId)) || null;
  const [catalogue, setCatalogue] = useState<CatalogueSkillDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Read the detail once per skill: the shell's loader changes identity with its
  // own loading state, so it is held in a ref rather than re-running the read.
  const loadRef = useRef(onLoadDetail);
  useEffect(() => {
    loadRef.current = onLoadDetail;
  });
  const poolName = pool?.name ?? null;
  useEffect(() => {
    if (poolName) void loadRef.current?.(poolName);
  }, [poolName]);

  useEffect(() => {
    if (pool || !sourceId || isBuiltIn) return;
    let live = true;
    setError(null);
    getCatalogueSkillDetail(sourceId, skillId)
      .then((detail) => {
        if (live) setCatalogue(detail);
      })
      .catch((err: unknown) => {
        if (live) setError(err instanceof Error ? err.message : i18n.t("plugins:errors.loadSkill"));
      });
    return () => {
      live = false;
    };
  }, [pool, sourceId, isBuiltIn, skillId, attempt]);

  const { loadDetail } = platform;
  const builtInId = builtIn?.name ?? null;
  useEffect(() => {
    if (builtInId) loadDetail(builtInId);
  }, [builtInId, loadDetail]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const detail = pool ? details?.[pool.name] : undefined;

  return useMemo(() => {
    if (pool) {
      return {
        model: poolSkillModel(pool),
        missing: false,
        content: detail?.content ?? null,
        files: detail?.files ?? null,
        error: null,
        retry,
      };
    }
    if (isBuiltIn) {
      const read = builtIn ? platform.details[builtIn.name] : undefined;
      return {
        model: builtIn ? builtInSkillModel(builtIn) : null,
        missing: !builtIn && !platform.loading && !platform.error,
        content: read?.content ?? null,
        files: read?.files ?? null,
        error: platform.error,
        retry: platform.retry,
      };
    }
    if (catalogue) {
      return {
        model: catalogueSkillModel(catalogue),
        missing: false,
        content: catalogue.content,
        files: catalogue.files,
        error: null,
        retry,
      };
    }
    return {
      model: null,
      missing: !sourceId && !loadingMySkills,
      content: null,
      files: null,
      error,
      retry,
    };
  }, [pool, detail, isBuiltIn, builtIn, platform, catalogue, sourceId, loadingMySkills, error, retry]);
}
