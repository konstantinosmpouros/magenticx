import { create } from "zustand";

import type { ProviderBlock } from "@/shared/lib/types";

/**
 * The last run the bridge refused because a provider was not usable (plan 47:
 * `409 provider_inactive` / `provider_key_invalid`, `428 provider_key_missing`).
 *
 * The send handlers (features/inference) catch the refusal far from the
 * composer that shows it, and they are plain functions, not components: they
 * report it here and the composer's banner reads it. The composer clears it
 * when the agent changes or its availability is read again.
 */
type ProviderBlockState = {
  block: ProviderBlock | null;
  report: (block: ProviderBlock) => void;
  clear: () => void;
};

export const useProviderBlockStore = create<ProviderBlockState>((set) => ({
  block: null,
  report: (block) => set({ block }),
  clear: () => set((state) => (state.block ? { block: null } : state)),
}));
