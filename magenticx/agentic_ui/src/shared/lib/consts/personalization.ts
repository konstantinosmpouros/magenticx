/**
 * Personalization catalogs — response-personality presets and the length caps
 * for user-authored custom instructions.
 *
 * Deliberately a LEAF except for the i18n engine (which imports no types or
 * consts barrel): `types/preferences.ts` imports `PersonalityId` from here
 * directly rather than through the consts barrel, which would otherwise close
 * a module cycle. Each preset's words are read from the `common` catalogue
 * when used (plan 54).
 */
import { i18n } from "../i18n";

// Personality presets for agent responses (Settings → Personalization),
// mirroring ChatGPT's taxonomy. Ids must match the bridge registry
// (schema PERSONALITY_IDS) and agents harness/personalization/personalization.py —
// both fail closed to "default" on an unknown id, so drift degrades safely.
const PERSONALITY_IDS = [
  "default",
  "professional",
  "friendly",
  "candid",
  "quirky",
  "efficient",
  "cynical",
  "nerdy",
] as const;

export const PERSONALITY_PRESETS = PERSONALITY_IDS.map((id) => ({
  id,
  get label(): string {
    return i18n.t(`common:lib.personalities.${id}.label`);
  },
  get description(): string {
    return i18n.t(`common:lib.personalities.${id}.description`);
  },
}));

export type PersonalityId = (typeof PERSONALITY_PRESETS)[number]["id"];

export const DEFAULT_PERSONALITY: PersonalityId = "default";

// Custom-instructions field caps — mirror the bridge schema's max_length so
// the dialog enforces limits client-side (with counters) and never trips a 422.
export const CUSTOM_INSTRUCTIONS_LIMITS = {
  nickname: 100,
  occupation: 150,
  traits: 1500,
  about: 1500,
} as const;
