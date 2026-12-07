import { useEffect, useMemo } from "react";

import {
  useAgentModelChoice,
  useInvalidateProviderData,
  useProviderList,
} from "@/shared/hooks/useProviderData";
import { choiceProviderBlock, describeProviderBlock, speechCapability } from "@/shared/lib/providers";
import { useProviderBlockStore } from "@/shared/stores/providerBlockStore";
import type { ProviderBlockCopy, ProviderCapability } from "@/shared/lib/types";

export type ComposerProviderGate = {
  /**
   * The banner's words when the next message cannot run, else null. Its
   * `action` is the hint every control that would start a run shows while
   * disabled (Send, dictation, voice mode, Try again, an edit's Send).
   */
  block: ProviderBlockCopy | null;
  /** Voice mode, dictation and read-aloud: OpenAI only today (plan 47 §3.6). */
  speech: ProviderCapability;
};

/**
 * Whether the composer's agent can run on the user's providers (plan 47 §3.4,
 * §3.6). Known before sending from the agent's model choice (`runnable`), and
 * learned from a refusal the bridge sent anyway (a provider turned off in
 * another tab): either way the composer shows "OpenAI is off. Turn it on or
 * pick another model" with its two links, never a generic error, and every
 * way to start a run is disabled. Called once, by the workspace, for the
 * agent in the header picker — which is a past conversation's own agent when
 * one is open — so a new chat and an old one are gated alike. A failed or
 * pending read never blocks: the bridge has the last word.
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
    const known = agentId ? choiceProviderBlock(choice.data, agentId) : null;
    const fromSend = reported && (!reported.agentId || reported.agentId === agentId) ? reported : null;
    const current = known ?? fromSend;
    return current ? describeProviderBlock(current, providers.data ?? []) : null;
  }, [agentId, choice.data, reported, providers.data]);

  const speech = useMemo(() => speechCapability(providers.data), [providers.data]);
  return { block, speech };
}
