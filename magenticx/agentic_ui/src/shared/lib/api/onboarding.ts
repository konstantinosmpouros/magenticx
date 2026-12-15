/**
 * The Get started checklist's API: the onboarding section of the user's
 * preferences (`/preferences/{user}/onboarding`). The bridge merges a change
 * over what it holds and answers with the whole section.
 */
import { requestJson } from "../http";
import { OnboardingStateSchema } from "../schemas";
import type { OnboardingPatch, OnboardingState } from "../types/onboarding";
import { PREFERENCES_BASE_PATH } from "./paths";
import { i18n } from "../i18n";

/** The person's checklist: lessons done or skipped, and whether the card is hidden. */
export async function getOnboarding(userId: string): Promise<OnboardingState> {
  return requestJson(`${PREFERENCES_BASE_PATH}/${userId}/onboarding`, {
    schema: OnboardingStateSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotLoadGetStarted"),
  });
}

/** Records lessons done or skipped, or hides / shows the card; returns the merged section. */
export async function updateOnboarding(userId: string, patch: OnboardingPatch): Promise<OnboardingState> {
  return requestJson(`${PREFERENCES_BASE_PATH}/${userId}/onboarding`, {
    method: "PATCH",
    csrf: true,
    body: patch,
    schema: OnboardingStateSchema,
    fallbackMessage: i18n.t("common:errors.api.couldNotSaveGetStarted"),
  });
}
