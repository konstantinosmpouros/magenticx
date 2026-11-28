import { useCallback } from "react";

import { useSkills } from "@/features/plugins/hooks/useSkills";
import type { CustomSkillCreatePayload, UserSkill } from "@/shared/lib/types";

type ToastFn = (opts: {
  title: string;
  description?: string;
  variant?: string;
  duration?: number;
}) => void;

type UseSkillLibraryCtx = {
  userId: string | null;
  toast: ToastFn;
  initialPool?: UserSkill[] | null;
  /** False until the session has been confirmed against the cookies. */
  authResolved?: boolean;
  requestPersist: () => void;
};

/**
 * The user's skill library for the whole workspace: useSkills plus the
 * persist-aware pool mutations.
 *
 * It runs in the shell (useChatWorkspace), not in the Plugins page, because two
 * surfaces read the same state — the Plugins page's Skills tab (the pool) and
 * an agent's Skills tab (which skills it uses) — and an assignment made on one
 * must show on the other without a refetch. The pool is also part of the
 * persisted UI snapshot (instant paint after a reload), which is why every pool
 * change asks for a persist.
 */
export function useSkillLibrary({
  userId,
  toast,
  initialPool,
  authResolved,
  requestPersist,
}: UseSkillLibraryCtx) {
  const skills = useSkills({ userId, toast, initialPool, authResolved });
  const { addRemoteToPool, createCustomInPool, removeFromPool } = skills;

  const handleAddRemoteSkill = useCallback(
    async (sourceId: string, skillId: string): Promise<boolean> => {
      const added = await addRemoteToPool(sourceId, skillId);
      if (added) requestPersist();
      return added;
    },
    [addRemoteToPool, requestPersist],
  );

  const handleCreateCustomSkill = useCallback(
    async (payload: CustomSkillCreatePayload): Promise<UserSkill | null> => {
      const created = await createCustomInPool(payload);
      if (created) requestPersist();
      return created;
    },
    [createCustomInPool, requestPersist],
  );

  const handleRemoveSkillFromPool = useCallback(
    async (skillName: string) => {
      await removeFromPool(skillName);
      requestPersist();
    },
    [removeFromPool, requestPersist],
  );

  return {
    ...skills,
    handleAddRemoteSkill,
    handleCreateCustomSkill,
    handleRemoveSkillFromPool,
  };
}
