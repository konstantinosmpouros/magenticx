import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { teamFor, teamLine } from "@/features/auth/lib/welcome";
import { getAgents } from "@/shared/lib/api";
import { loadSession } from "@/shared/lib/authStorage";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/** How long the story's catalogue read stays fresh: the story lasts a minute or two. */
const CATALOGUE_STALE_MS = 5 * 60_000;

/**
 * The real catalogue's agents as the story's team, the picked interests
 * marked "For you" (teamFor). On a replay the workspace has the catalogue
 * already; on the first sign-in the story plays before the workspace exists,
 * so it reads the catalogue itself (keyed on the session's user, like every
 * query, so another account never sees this one's answer).
 */
export function useWelcomeTeam(picked: string[]) {
  const loaded = useWorkspaceStore((s) => s.agents);
  const userId = loadSession()?.userId ?? null;
  const { data } = useQuery({
    queryKey: ["welcome-agents", userId],
    queryFn: getAgents,
    enabled: loaded.length === 0 && userId !== null,
    staleTime: CATALOGUE_STALE_MS,
  });
  return useMemo(() => {
    const catalogue = loaded.length ? loaded : (data ?? []);
    return { team: teamFor(catalogue, picked), line: teamLine(catalogue) };
  }, [loaded, data, picked]);
}
