/**
 * Settings → Research's API (plan 06): the user's source policy for Deep
 * research, `/preferences/{user}/research`. A save sends the whole section
 * and answers with it as stored — hostnames normalised (lower-cased, `www.`
 * dropped) — so the form shows what the agent will actually enforce. A 422
 * is a hostname the bridge refused (or a list past 200).
 */
import { requestJson } from "../http";
import { ResearchPreferencesSchema } from "../schemas";
import type { ResearchPreferences } from "../types/research";
import { PREFERENCES_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

const researchPath = (userId: string) => `${PREFERENCES_BASE_PATH}/${encodeURIComponent(userId)}/research`;

/** The user's research preferences (neutral defaults when never saved). */
export async function getResearchPreferences(userId: string): Promise<ResearchPreferences> {
  return requestJson(researchPath(userId), {
    schema: ResearchPreferencesSchema,
    fallbackMessage: i18n.t("settings:research.loadFailed"),
  });
}

/** Saves the whole section; returns it normalised, as the bridge stored it. */
export async function updateResearchPreferences(
  userId: string,
  preferences: ResearchPreferences,
): Promise<ResearchPreferences> {
  return requestJson(researchPath(userId), {
    method: "PUT",
    csrf: true,
    body: preferences,
    schema: ResearchPreferencesSchema,
    fallbackMessage: i18n.t("settings:research.saveFailed"),
  });
}
