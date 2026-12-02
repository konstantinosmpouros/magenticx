import type { CompanionState, VoiceModeStatus } from "@/shared/lib/types";

/**
 * The voice pet's state, from the realtime session's own status and mute flag
 * (useRealtimeVoiceSession): each status has its own — waking up while the
 * session connects, a zipped mouth when muted, sad when the session failed.
 */
export function petStateForVoice(status: VoiceModeStatus, muted: boolean): CompanionState {
  if (status === "error") return "sad";
  if (muted || status === "muted") return "muted";
  if (status === "connecting") return "waking";
  if (status === "listening") return "listening";
  if (status === "thinking") return "thinking";
  if (status === "speaking") return "speaking";
  return "idle";
}
