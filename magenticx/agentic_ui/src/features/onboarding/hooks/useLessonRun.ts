import { create } from "zustand";

import type { OnboardingLessonId } from "@/shared/lib/types";

/**
 * Which Get started lesson is running, if any. The card starts one, the shell
 * draws it (LessonTour) and clears it when the tour is gone. `n` restarts the
 * same lesson when it is replayed while still mounted.
 */
type LessonRunState = {
  run: { id: OnboardingLessonId; n: number } | null;
  start: (id: OnboardingLessonId) => void;
  stop: () => void;
};

export const useLessonRun = create<LessonRunState>()((set) => ({
  run: null,
  start: (id) => set((s) => ({ run: { id, n: (s.run?.n ?? 0) + 1 } })),
  stop: () => set({ run: null }),
}));
