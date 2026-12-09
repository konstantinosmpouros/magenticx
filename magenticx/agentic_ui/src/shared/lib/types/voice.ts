// ------------------------------------------------------
// Voice Mode
// ------------------------------------------------------

/** What voice mode is doing now: the voice body (the pet) and its label follow it. */
export type VoiceModeStatus =
  "closed" | "connecting" | "listening" | "thinking" | "speaking" | "muted" | "error";
