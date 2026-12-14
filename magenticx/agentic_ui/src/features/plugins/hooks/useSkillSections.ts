import { useCallback, useEffect, useState } from "react";

import { searchCatalogue } from "@/shared/lib/api";
import type { CatalogueSkill, SkillSection } from "@/shared/lib/types";
import { SKILL_SECTIONS } from "@/features/plugins/lib/groups";

/** One Skills-tab section on the main view: its first rows and how many it holds. */
export type SkillSectionRows = { id: SkillSection; title: string; skills: CatalogueSkill[]; total: number };

export type SkillSectionsState = {
  /** The sections that hold skills, in order; null while the first load runs. */
  sections: SkillSectionRows[] | null;
  error: string | null;
  /** False when the server has remote sources switched off. */
  remoteEnabled: boolean;
  retry: () => void;
};

/**
 * The Skills tab's main view: the first `rows` skills of every section
 * (`SKILL_SECTIONS`), one request each, all at once. Which skill is in which
 * section is decided by the server; an empty section drops out. Loaded only
 * while `enabled` (the tab is on its main view); a failure is one inline
 * error with a retry.
 */
export function useSkillSections(enabled: boolean, rows: number): SkillSectionsState {
  const [sections, setSections] = useState<SkillSectionRows[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [remoteEnabled, setRemoteEnabled] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    Promise.all(
      SKILL_SECTIONS.map((section) =>
        searchCatalogue("", { limit: rows, section: section.id, signal: controller.signal }),
      ),
    )
      .then((pages) => {
        if (controller.signal.aborted) return;
        setRemoteEnabled(pages.every((page) => page.remoteEnabled));
        setSections(
          SKILL_SECTIONS.map((section, index) => ({
            ...section,
            skills: pages[index]!.results,
            total: pages[index]!.total,
          })).filter((section) => section.skills.length > 0),
        );
        setError(null);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Could not load the skill catalogue.");
      });
    return () => controller.abort();
  }, [enabled, rows, attempt]);

  const retry = useCallback(() => {
    setError(null);
    setAttempt((n) => n + 1);
  }, []);

  return { sections, error, remoteEnabled, retry };
}
