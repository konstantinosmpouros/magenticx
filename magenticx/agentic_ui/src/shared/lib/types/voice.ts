// ------------------------------------------------------
// Voice Mode Schemas
// ------------------------------------------------------
// RealtimeVoice comes from the consts LEAF module directly
// (never the `../consts` barrel) — see the note in `./preferences`.
import type { RealtimeVoice } from "../consts/voice";

// `RealtimeVoiceSessionResponse` is inferred from its Zod schema
// (see `../schemas`).
export type { RealtimeVoiceSessionResponse } from "../schemas";

export type VoiceModeStatus =
  "closed" | "connecting" | "listening" | "thinking" | "speaking" | "muted" | "error";

export type RealtimeVoiceSessionRequest = {
  agentId: string;
  conversationId?: string | null;
  sdp: string;
  voice?: RealtimeVoice;
  /** `navigator.languages`: the bridge infers the likely languages from them and the chat. */
  browserLanguages?: string[];
};

export type RealtimeVoiceConversationEventRequest = {
  conversationId: string;
  role: "user" | "assistant";
  transcript: string;
  itemId?: string | null;
  responseId?: string | null;
  rawEvent?: Record<string, any> | null;
};
