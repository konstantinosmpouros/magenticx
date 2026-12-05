import { providerOfSpec, specStatus } from "@/shared/lib/providers";
import type {
  AgentDraft,
  AgentDraftSubAgent,
  Provider,
  ProviderBlock,
  ProviderModelGroup,
} from "@/shared/lib/types";

/**
 * Whether a builder draft can run on the user's providers (plan 47 §3.4), so
 * Try it can say so before a message is sent: the bridge refuses a trial
 * whose tree names a model of a provider that is off, and the same words
 * appear here first.
 */

/** Every model the draft names: the main agent's and each sub-agent's own (an inherited one is the main's). */
export function draftModelSpecs(draft: Pick<AgentDraft, "model" | "subagents">): string[] {
  const specs = new Set<string>();
  if (draft.model) specs.add(draft.model);
  const walk = (nodes: readonly AgentDraftSubAgent[]) => {
    for (const node of nodes) {
      if (node.model) specs.add(node.model);
      walk(node.subagents);
    }
  };
  walk(draft.subagents);
  return [...specs];
}

/**
 * The block a draft's models run into, naming every provider that is off (or
 * whose key was rejected), or null when they can all run. A model its active
 * provider no longer lists is not a provider block: the builder's own check
 * flags it on the field. Null while the lists are still loading.
 */
export function draftProviderBlock(
  draft: Pick<AgentDraft, "model" | "subagents">,
  groups: readonly ProviderModelGroup[] | null,
  providers: readonly Provider[] | null,
): ProviderBlock | null {
  if (!groups || !providers || providers.length === 0) return null;
  const off = new Set<string>();
  let rejected = false;
  for (const spec of draftModelSpecs(draft)) {
    const status = specStatus(spec, groups, providers);
    if (!status || status.reason === "model_unavailable") continue;
    off.add(providerOfSpec(spec));
    if (status.reason === "provider_broken") rejected = true;
  }
  if (!off.size) return null;
  return {
    code: rejected ? "provider_key_invalid" : "provider_inactive",
    providers: [...off],
    agentId: null,
  };
}
