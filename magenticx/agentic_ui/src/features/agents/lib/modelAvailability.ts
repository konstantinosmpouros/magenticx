import { specsProviderBlock } from "@/shared/lib/providers";
import type {
  AgentDraft,
  AgentDraftSubAgent,
  AgentModelOption,
  Provider,
  ProviderBlock,
  ProviderModelGroup,
} from "@/shared/lib/types";

/**
 * The builder's view of the user's models (plan 47): the picker list flattened
 * for labels and the YAML help, and whether a draft can run on the user's
 * providers, so Try it can say so before a message is sent — the bridge
 * refuses a trial whose tree names a model of a provider that is off, and the
 * same words appear here first.
 */

/**
 * The picker list as one flat list, in its order (newest first within each
 * provider). The first model is the one a new agent starts on.
 */
export function modelOptionsOf(groups: readonly ProviderModelGroup[]): AgentModelOption[] {
  return groups.flatMap((group, groupIndex) =>
    group.models.map((model, index) => ({
      id: model.spec,
      label: model.name,
      default: groupIndex === 0 && index === 0,
    })),
  );
}

/** Every model the draft names: the main agent's and each sub-agent's own (an inherited one is the main's). */
function draftModelSpecs(draft: Pick<AgentDraft, "model" | "subagents">): string[] {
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
  return specsProviderBlock(draftModelSpecs(draft), groups, providers);
}
