/**
 * User preferences API. (The Usage tab's calls live in `./usage`.)
 */
import { requestJson, requestVoid } from "../http";
import { AutoArchiveSchema, UiLanguageStateSchema, WireObjectSchema } from "../schemas";
import type { AutoArchiveMonths } from "../schemas";
import type { UiLanguage } from "../types/i18n";
import {
  normalizeCustomInstructions,
  normalizePersonality,
  normalizeRealtimeVoice,
} from "../utils";
import { PREFERENCES_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

// Map the raw preferences payload (mixed camelCase) into the app shape, applying
// the same per-field defaults on both read and write so the two paths cannot
// drift. Tool disable-list entries are passed through verbatim.
function mapUserPreferences(data: unknown) {
  const record = (data ?? {}) as Record<string, unknown>;
  const suggestionsEnabled =
    typeof record.suggestionsEnabled === "boolean" ? record.suggestionsEnabled : true;
  const showMessageTokenUsage =
    typeof record.showMessageTokenUsage === "boolean" ? record.showMessageTokenUsage : false;
  const searchPastConvs =
    typeof record.searchPastConvs === "boolean" ? record.searchPastConvs : false;
  const useMemory = typeof record.useMemory === "boolean" ? record.useMemory : true;
  const personality = normalizePersonality(record.personality);
  const customInstructions = normalizeCustomInstructions(record.customInstructions);
  const voiceModeVoice = normalizeRealtimeVoice(record.voiceModeVoice);

  return {
    suggestionsEnabled,
    showMessageTokenUsage,
    searchPastConvs,
    useMemory,
    personality,
    customInstructions,
    voiceModeVoice,
  };
}

// Fetch user preferences
export async function getUserPreferences(userId: string) {
  const data = await requestJson(`${PREFERENCES_BASE_PATH}/${userId}`, {
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchUserPreferences"),
  });
  return mapUserPreferences(data);
}

// Update user preferences
export async function updateUserPreferences(userId: string, prefs: unknown) {
  const data = await requestJson(`${PREFERENCES_BASE_PATH}/${userId}`, {
    method: "PUT",
    csrf: true,
    body: prefs,
    schema: WireObjectSchema,
    fallbackMessage: i18n.t("common:errors.api.failedUpdateUserPreferences"),
  });
  return mapUserPreferences(data);
}

// The interface language (plan 54): its own route, outside the full-replace
// PUT above, so a save of other settings can never reset it.

/** The account's interface language, or null for "Auto" (follow the browser). */
export async function getUiLanguage(userId: string): Promise<UiLanguage | null> {
  const data = await requestJson(`${PREFERENCES_BASE_PATH}/${userId}/ui-language`, {
    schema: UiLanguageStateSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotLoadLanguage"),
  });
  return data.uiLanguage ?? null;
}

/** Save the account's interface language (null = "Auto"); returns what was stored. */
export async function setUiLanguage(userId: string, uiLanguage: UiLanguage | null): Promise<UiLanguage | null> {
  const data = await requestJson(`${PREFERENCES_BASE_PATH}/${userId}/ui-language`, {
    method: "PUT",
    csrf: true,
    body: { uiLanguage },
    schema: UiLanguageStateSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotSaveLanguage"),
  });
  return data.uiLanguage ?? null;
}

// When unused chats are archived: its own route too, for the same reason.

/** After how many months with nothing new a chat is archived (0 = never). */
export async function getAutoArchive(userId: string): Promise<AutoArchiveMonths> {
  const data = await requestJson(`${PREFERENCES_BASE_PATH}/${userId}/auto-archive`, {
    schema: AutoArchiveSchema,
    fallbackMessage: i18n.t("common:errors.api.failedFetchUserPreferences"),
  });
  return data.autoArchiveMonths;
}

/** Choose it; the bridge follows it on its next daily pass. */
export async function saveAutoArchive(userId: string, autoArchiveMonths: AutoArchiveMonths): Promise<void> {
  await requestVoid(`${PREFERENCES_BASE_PATH}/${userId}/auto-archive`, {
    method: "PUT",
    csrf: true,
    body: { autoArchiveMonths },
    fallbackMessage: i18n.t("common:errors.api.failedUpdateUserPreferences"),
  });
}
