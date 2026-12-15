/**
 * Voice catalogs — the realtime voices and the languages voice mode can be
 * driven in.
 *
 * There is deliberately no separate read-aloud catalog. Read-aloud once had its
 * own voice list and `readAloudVoice` preference; both were collapsed into the
 * single `voiceModeVoice` preference, and the bridge now resolves the TTS voice
 * server-side through the realtime allow-list. One catalog drives live voice
 * mode and read-aloud alike (see VoiceTab, whose per-voice preview button calls
 * the read-aloud endpoint).
 *
 * Deliberately a LEAF except for the i18n engine: `types/preferences.ts` and
 * `types/voice.ts` import `RealtimeVoice` from here directly rather than
 * through the consts barrel, which would otherwise close a module cycle. A
 * voice's name is a name; its description is read from the `common`
 * catalogue when used (plan 54).
 */
import { i18n } from "../i18n";

const VOICES = [
  { id: "alloy", label: "Alloy", gender: "male", genderSymbol: "♂" },
  { id: "ash", label: "Ash", gender: "male", genderSymbol: "♂" },
  { id: "ballad", label: "Ballad", gender: "male", genderSymbol: "♂" },
  { id: "cedar", label: "Cedar", gender: "male", genderSymbol: "♂" },
  { id: "coral", label: "Coral", gender: "female", genderSymbol: "♀" },
  { id: "echo", label: "Echo", gender: "male", genderSymbol: "♂" },
  { id: "marin", label: "Marin", gender: "female", genderSymbol: "♀" },
  { id: "sage", label: "Sage", gender: "female", genderSymbol: "♀" },
  { id: "shimmer", label: "Shimmer", gender: "female", genderSymbol: "♀" },
  { id: "verse", label: "Verse", gender: "female", genderSymbol: "♀" },
] as const;

export const REALTIME_VOICES = VOICES.map((voice) => ({
  ...voice,
  get description(): string {
    return i18n.t(`common:lib.voices.${voice.id}`);
  },
}));

export type RealtimeVoice = (typeof REALTIME_VOICES)[number]["id"];

export const DEFAULT_REALTIME_VOICE: RealtimeVoice = "alloy";


/**
 * Voice mode's limits. The audio goes straight from the browser to OpenAI
 * (WebRTC), on the user's own key, so these are kept here: nothing on our side
 * sees the stream to stop it.
 *
 * - A session ends after VOICE_SESSION_MAX_MS, with a notice
 *   VOICE_SESSION_WARNING_MS before (OpenAI's own cap is longer).
 * - A session nobody speaks in — no speech, no reply — for VOICE_IDLE_MS ends
 *   too: a forgotten open tab keeps a paid session and the microphone open.
 * - A typed message in voice mode is cut at VOICE_TEXT_MAX_CHARS.
 */
export const VOICE_SESSION_MAX_MS = 30 * 60_000;
export const VOICE_SESSION_WARNING_MS = 60_000;
export const VOICE_IDLE_MS = 3 * 60_000;
export const VOICE_TEXT_MAX_CHARS = 4_000;
