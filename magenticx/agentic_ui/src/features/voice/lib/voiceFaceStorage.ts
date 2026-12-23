/**
 * Per-browser memory for voice mode's face: the pet, or a character in its own
 * space (features/avatar). A small choice read on the first render, so it is
 * kept outside the IndexedDB UI snapshot, like `sidebarStorage.ts`.
 */
export const VOICE_FACES = ["voice", "avatar"] as const;
export type VoiceFace = (typeof VOICE_FACES)[number];

const STORAGE_KEY = "mx_voice_face";

/** The face last chosen; the pet when there is none, or it is not one we know. */
export function loadVoiceFace(): VoiceFace {
  try {
    return localStorage.getItem(STORAGE_KEY) === "avatar" ? "avatar" : "voice";
  } catch {
    return "voice";
  }
}

export function saveVoiceFace(face: VoiceFace): void {
  try {
    localStorage.setItem(STORAGE_KEY, face);
  } catch {
    // localStorage unavailable: the choice still holds for this document
  }
}
