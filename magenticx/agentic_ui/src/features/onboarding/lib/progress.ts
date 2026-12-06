import { LESSONS } from "@/features/onboarding/lib/lessons";
import type { OnboardingPatch, OnboardingState } from "@/shared/lib/types";

/**
 * The Get started checklist's arithmetic, pure so it is testable: merging a
 * change the way the bridge does, and counting what is left.
 */

/** `patch` over `state`, the bridge's rules: lessons key by key, a done lesson stays done. */
export function mergeOnboarding(state: OnboardingState, patch: OnboardingPatch): OnboardingState {
  const lessons = { ...state.lessons };
  for (const [id, next] of Object.entries(patch.lessons ?? {}) as [keyof OnboardingState["lessons"], "done" | "skipped"][]) {
    if (lessons[id] === "done") continue;
    lessons[id] = next;
  }
  return { lessons, hidden: patch.hidden ?? state.hidden };
}

/** How many lessons are done or skipped. */
export const settledCount = (state: OnboardingState): number =>
  LESSONS.filter((lesson) => state.lessons[lesson.id]).length;

/** Every lesson is done or skipped. */
export const allSettled = (state: OnboardingState): boolean => settledCount(state) === LESSONS.length;
