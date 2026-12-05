import { useEffect, useMemo } from "react";

import {
  useAgentModelChoice,
  useInvalidateProviderData,
  useProviderList,
} from "@/shared/hooks/useProviderData";
import { describeProviderBlock, providerOfSpec, speechCapability } from "@/shared/lib/providers";
import { useProviderBlockStore } from "@/shared/stores/providerBlockStore";
import type { AgentModelChoice, ProviderBlock, ProviderCapability } from "@/shared/lib/types";

/** The block an agent's model choice implies before anything is sent, or null when it can run. */
function blockFromChoice(choice: AgentModelChoice | undefined, agentId: string): ProviderBlock | null {
  if (!choice || choice.runnable) return null;
  const blocked = choice.slots.filter((slot) => !slot.available && slot.reason !== "model_unavailable");
  const providers = [
    ...new Set(
      blocked
        .map((slot) => slot.provider ?? (slot.effectiveSpec ? providerOfSpec(slot.effectiveSpec) : ""))
        .filter(Boolean),
    ),
  ];
  if (!providers.length) return null;
  return {
    code: blocked.some((slot) => slot.reason === "provider_broken") ? "provider_key_invalid" : "provider_inactive",
    providers,
    agentId,
  };
}

export type ComposerProviderGate = {
  /** The banner's words when the next message cannot run, else null (send is then disabled). */
  block: { title: string; description: string; provider: string | null } | null;
  /** Voice mode, dictation and read-aloud: OpenAI only today (plan 47 §3.6). */
  speech: ProviderCapability;
};

/**
 * Whether the composer's agent can run on the user's providers (plan 47 §3.4,
 * §3.6). Known before sending from the agent's model choice (`runnable`), and
 * learned from a refusal the bridge sent anyway (a provider turned off in
 * another tab): either way the composer shows "OpenAI is off. Turn it on or
 * pick another model" with its two links, never a generic error, and Send is
 * disabled. A failed or pending read never blocks: the bridge has the last word.
 */
export function useComposerProviderGate(userId: string | null, agentId: string | null): ComposerProviderGate {
  const choice = useAgentModelChoice(userId, agentId);
  const providers = useProviderList(userId);
  const invalidate = useInvalidateProviderData(userId);
  const reported = useProviderBlockStore((s) => s.block);
  const clearReported = useProviderBlockStore((s) => s.clear);

  // A refusal means what this page knew is stale: read it again. The fresh
  // answer then speaks for itself, so the reported refusal is dropped.
  useEffect(() => {
    if (reported) void invalidate();
  }, [reported, invalidate]);
  useEffect(() => {
    clearReported();
  }, [agentId, choice.dataUpdatedAt, clearReported]);

  const block = useMemo(() => {
    const known = agentId ? blockFromChoice(choice.data, agentId) : null;
    const fromSend = reported && (!reported.agentId || reported.agentId === agentId) ? reported : null;
    const current = known ?? fromSend;
    return current ? describeProviderBlock(current, providers.data ?? []) : null;
  }, [agentId, choice.data, reported, providers.data]);

  const speech = useMemo(() => speechCapability(providers.data), [providers.data]);
  return { block, speech };
}
