import type { CustomSkillCreatePayload, UserSkill, UserSkillDetail } from "@/shared/lib/types";

/** The shell's skill library and its writes, as the Plugins page needs them. */
export type SkillLibrary = {
  mySkills: UserSkill[];
  loading: boolean;
  details?: Record<string, UserSkillDetail>;
  onLoadDetail?: (skillName: string) => Promise<void>;
  onRemove?: (skillName: string) => Promise<void>;
  /** Resolves true when the skill landed in the list. */
  onAddRemoteSkillToPool?: (sourceId: string, skillId: string) => Promise<boolean>;
  onCreateCustomSkill?: (payload: CustomSkillCreatePayload) => Promise<UserSkill | null>;
  /** Re-read the list from the server (an agent may have written to it). */
  onRefreshMySkills: () => Promise<void>;
};
