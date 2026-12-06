import { useCallback, useMemo, useState } from "react";

import { useAgentModelChoice, useProviderModels } from "@/shared/hooks/useProviderData";
import { loadAgentEffort, saveAgentEffort } from "@/shared/lib/effortStorage";
import { findModel } from "@/shared/lib/providers";
import type { AgentEffortChoice, EffortLevel } from "@/shared/lib/types";
import { resolveEffort } from "@/features/chat/lib/effort";

const NO_EFFORTS: readonly EffortLevel[] = [];

export type AgentEffortState = {
  /** The levels the agent's model takes, in the server's order; empty → no picker. */
  efforts: readonly EffortLevel[];
  /** The level in use for this agent, or null when it takes none. */
  effort: EffortLevel | null;
  /** What the send flow carries: the pick and the agent it is for. Null with no agent. */
  choice: AgentEffortChoice | null;
  setEffort: (level: EffortLevel) => void;
};

/**
 * The reasoning effort for the agent the next message goes to (the composer's
 * picker). The levels are a fact of the agent's main model (plan 47 §3.10):
 * the agent's model slots (`GET /agents/{user}/{agent}/model`) say which
 * model its main slot runs on, and the picker list (`GET /providers/{user}/
 * models`) says which levels that model takes. A model with no known levels,
 * one whose provider is off, or a failed or pending load all read as "no
 * levels": the picker hides and the message goes without an effort. The pick
 * is remembered per agent in this browser and falls back to the model's
 * default (else the middle level) once the model no longer lists it.
 */
export function useAgentEffort({
  userId,
  agentId,
}: {
  userId: string | null;
  agentId: string | null;
}): AgentEffortState {
  const choice = useAgentModelChoice(userId, agentId);
  const models = useProviderModels(userId);
  const mainSpec = useMemo(() => {
    const slots = choice.data?.slots ?? [];
    return (slots.find((slot) => slot.slot === "main") ?? slots[0])?.effectiveSpec ?? null;
  }, [choice.data]);
  const mainModel = useMemo(
    () => findModel(models.data ?? [], mainSpec)?.model ?? null,
    [models.data, mainSpec],
  );
  const efforts = mainModel?.effortLevels ?? NO_EFFORTS;
  const defaultEffort = mainModel?.defaultEffort ?? null;

  // Picks made in this document, by agent; storage holds the ones from before.
  const [picked, setPicked] = useState<Record<string, EffortLevel>>({});
  const stored = useMemo(
    () => (agentId ? (picked[agentId] ?? loadAgentEffort(agentId)) : null),
    [agentId, picked],
  );
  const effort = resolveEffort(efforts, defaultEffort, stored);

  const setEffort = useCallback(
    (level: EffortLevel) => {
      if (!agentId) return;
      setPicked((prev) => (prev[agentId] === level ? prev : { ...prev, [agentId]: level }));
      saveAgentEffort(agentId, level);
    },
    [agentId],
  );

  const effortChoice = useMemo<AgentEffortChoice | null>(
    () => (agentId ? { agentId, level: effort } : null),
    [agentId, effort],
  );

  return { efforts, effort, choice: effortChoice, setEffort };
}
