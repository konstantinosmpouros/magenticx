import { useCallback, useState } from "react";

import {
  loadVoiceFace,
  saveVoiceFace,
  type VoiceFace,
} from "@/features/voice/lib/voiceFaceStorage";

/** What the user sees in voice mode: the pet or the avatar, as they left it. */
export function useVoiceFace(): [VoiceFace, (face: VoiceFace) => void] {
  const [face, setFace] = useState<VoiceFace>(loadVoiceFace);
  const pick = useCallback((next: VoiceFace) => {
    setFace(next);
    saveVoiceFace(next);
  }, []);
  return [face, pick];
}
