// ------------------------------------------------------
// User Preferences Schemas
// ------------------------------------------------------
// PersonalityId / RealtimeVoice are imported from the
// consts LEAF modules directly (never the `../consts` barrel) — the barrel
// pulls in the transforms, which import back from `types/`, so going through it
// would create a module cycle.
import type { PersonalityId } from "../consts/personalization";
import type { RealtimeVoice } from "../consts/voice";

export type { AutoArchiveMonths } from "../schemas";

// User-authored custom instructions injected into deep-agent system prompts
// while `enabled` is true. Field lengths are capped by CUSTOM_INSTRUCTIONS_LIMITS
// (mirroring the bridge schema).
export type CustomInstructions = {
  enabled: boolean;
  nickname: string;
  occupation: string;
  traits: string;
  about: string;
};

export type UserPreferences = {
  suggestionsEnabled?: boolean;
  showMessageTokenUsage?: boolean;
  searchPastConvs?: boolean;
  useMemory?: boolean;
  personality?: PersonalityId;
  customInstructions?: CustomInstructions;
  voiceModeVoice?: RealtimeVoice;
};

