import { createContext, useContext } from "react";

import type { ProviderCapability } from "./types";

// Whether read-aloud can run for this user (plan 47 §3.6: it needs OpenAI
// turned on). Provided by the chat page from the provider list and read by the
// message action bar, so the reason reaches every message without being
// threaded through the message components. Outside a provider it is
// available: a shared conversation shows no read-aloud anyway, and the bridge
// refuses the call if it cannot run.
const AVAILABLE: ProviderCapability = { available: true, reason: null };

export const SpeechCapabilityContext = createContext<ProviderCapability>(AVAILABLE);

export function useSpeechCapability(): ProviderCapability {
  return useContext(SpeechCapabilityContext);
}
