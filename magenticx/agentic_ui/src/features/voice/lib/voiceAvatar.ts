import type { AvatarState } from "@/features/avatar/lib/engine/poses";
import type { VoiceModeStatus } from "@/shared/lib/types";

/**
 * The avatar's state, from the voice session's own status. Muted, it is left
 * to itself (it strolls, sits, looks around): the bar below shows the
 * microphone is off, and an avatar with its mouth zipped for minutes would not
 * be company.
 */
export function avatarStateForVoice(status: VoiceModeStatus, muted: boolean): AvatarState {
  if (status === "error") return "sad";
  if (status === "connecting") return "waking";
  if (status === "thinking") return "thinking";
  if (status === "speaking") return "speaking";
  if (status === "listening" && !muted) return "listening";
  return "idle";
}
