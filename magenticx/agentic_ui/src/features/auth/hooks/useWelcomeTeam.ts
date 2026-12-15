import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { constellationFor } from "@/features/auth/lib/welcome";
import { getAgents } from "@/shared/lib/api";
import { loadSession } from "@/shared/lib/authStorage";
import type { Agent } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/** How long the story's catalogue read stays fresh: the story lasts a minute or two. */
const CATALOGUE_STALE_MS = 5 * 60_000;
/** One empty catalogue, so the stars are not rebuilt on every render while it loads. */
const NO_AGENTS: Agent[] = [];

/**
 * The last chapter's five stars (constellationFor), the picked interests
 * marked "For you". Omni wears the real catalogue's everyday agent's icon.
 * The story plays on the first sign-in, before the workspace exists, so it
 * reads the catalogue itself unless the workspace already has it (keyed on
 * the session's user, like every query, so another account never sees this
 * one's answer).
 */
export function useWelcomeTeam(picked: string[]) {
  const { t } = useTranslation("auth");
  const loaded = useWorkspaceStore((s) => s.agents);
  const userId = loadSession()?.userId ?? null;
  const { data } = useQuery({
    queryKey: ["welcome-agents", userId],
    queryFn: getAgents,
    enabled: loaded.length === 0 && userId !== null,
    staleTime: CATALOGUE_STALE_MS,
  });
  const catalogue = loaded.length ? loaded : (data ?? NO_AGENTS);
  return useMemo(() => constellationFor(catalogue, picked, t), [catalogue, picked, t]);
}
