import type { z } from "zod";

import type {
  OnboardingLessonIdSchema,
  OnboardingLessonStateSchema,
  OnboardingStateSchema,
} from "../schemas";

/**
 * The Get started checklist's contracts: which lessons a person has done or
 * skipped, and whether they hid the card. Stored on the bridge in
 * `user_preferences.onboarding`, so it follows them between browsers.
 */

/** One lesson of the checklist. */
export type OnboardingLessonId = z.infer<typeof OnboardingLessonIdSchema>;
/** How a lesson ended; a lesson not yet met is absent. */
export type OnboardingLessonState = z.infer<typeof OnboardingLessonStateSchema>;
/** The person's checklist as the bridge holds it. */
export type OnboardingState = z.infer<typeof OnboardingStateSchema>;
/** A change: only the lessons sent change; `hidden` when sent. */
export type OnboardingPatch = {
  lessons?: Partial<Record<OnboardingLessonId, OnboardingLessonState>>;
  hidden?: boolean;
};
