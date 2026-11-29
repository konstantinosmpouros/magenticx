import type { CatalogueSkill } from "@/shared/lib/types";

/**
 * A catalogue result's identity: its source as well as its id, since two
 * sources can publish a skill with the same name. Keys the list rows, the
 * per-row Add state and the opened rows' details alike.
 */
export const catalogueKey = (skill: Pick<CatalogueSkill, "sourceId" | "skillId">) =>
  `${skill.sourceId}/${skill.skillId}`;
