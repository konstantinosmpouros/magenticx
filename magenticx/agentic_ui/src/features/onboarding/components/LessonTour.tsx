// A Get started lesson, running: its steps on the one tour engine
// (GuidedTour) that the first-visit welcome uses too.
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";

import { GuidedTour } from "@/features/onboarding/components/GuidedTour";
import { useLessonRun } from "@/features/onboarding/hooks/useLessonRun";
import { useOnboarding } from "@/features/onboarding/hooks/useOnboarding";
import { lessonById, lessonStepsFor, type Lesson } from "@/features/onboarding/lib/lessons";
import { useIsMobile } from "@/shared/hooks/use-mobile";

/** The pet's goodbye: a lesson ticked by doing the thing says so. */
const goodbyeKey = (lesson: Lesson) =>
  lesson.doneBy === "tour" ? "lesson.goodbyeDone" : "lesson.goodbyeYourTurn";

/**
 * Draws the lesson `useLessonRun` holds, and records how it ended: "Skip
 * lesson" on its first step marks it skipped; finishing a lesson that is
 * ticked by its tour (nothing to detect) marks it done. A lesson ticked by
 * the user's data stays open until they have done the thing (the card
 * notices). ✕ / Esc just closes it.
 *
 * Mounted by the shell (lazily) while a lesson runs, keyed by the run, so a
 * replay starts from its first step.
 */
export default function LessonTour() {
  const { t } = useTranslation("onboarding");
  const run = useLessonRun((s) => s.run);
  const stop = useLessonRun((s) => s.stop);
  const { settle } = useOnboarding();
  const isMobile = useIsMobile();
  const lesson = run ? lessonById(run.id) : undefined;
  const steps = useMemo(() => (lesson ? lessonStepsFor(lesson, isMobile) : []), [lesson, isMobile]);

  const skip = useCallback(() => {
    if (lesson) settle({ [lesson.id]: "skipped" });
  }, [lesson, settle]);
  const complete = useCallback(() => {
    if (lesson?.doneBy === "tour") settle({ [lesson.id]: "done" });
  }, [lesson, settle]);

  if (!lesson || !run) return null;
  return (
    <GuidedTour
      key={run.n}
      steps={steps}
      eyebrow={lesson.title}
      skipLabel={t("lesson.skipLesson")}
      onSkip={skip}
      finishLabel={t("cta.done")}
      goodbye={t(goodbyeKey(lesson))}
      onComplete={complete}
      onExit={stop}
    />
  );
}
