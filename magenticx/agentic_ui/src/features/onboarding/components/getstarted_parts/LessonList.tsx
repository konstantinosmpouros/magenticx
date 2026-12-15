import { Check, Circle, CircleDot, Redo2 } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { Lesson } from "@/features/onboarding/lib/lessons";
import type { OnboardingLessonId, OnboardingLessonState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";

type LessonListProps = {
  lessons: Lesson[];
  stateOf: (id: OnboardingLessonId) => OnboardingLessonState | undefined;
  onStart: (id: OnboardingLessonId) => void;
  onSkip: (id: OnboardingLessonId) => void;
  /** Each row's one-line "what it is" under the title (the popover has room for it). */
  showAbout?: boolean;
  /** The lesson up next: its row is lit, its mark a filled dot in the brand colour. */
  nextId?: OnboardingLessonId;
};

/** A lesson's mark: ✓ done, ⤼ skipped, an empty ring still to do. Never colour alone. */
function LessonMark({ state, next }: { state: OnboardingLessonState | undefined; next: boolean }) {
  if (state === "done") {
    return (
      <span className="grid size-4 shrink-0 place-items-center rounded-full bg-primary text-primary-foreground">
        <Check className="size-2.5" strokeWidth={3.5} aria-hidden />
      </span>
    );
  }
  if (state === "skipped") return <Redo2 className="size-4 shrink-0 text-muted-foreground/70" aria-hidden />;
  if (next) return <CircleDot className="size-4 shrink-0 text-primary" strokeWidth={2} aria-hidden />;
  return <Circle className="size-4 shrink-0 text-muted-foreground/50" strokeWidth={1.75} aria-hidden />;
}

/**
 * The Get started lessons as a compact list: a row starts (or replays) its
 * lesson's tour; an open lesson has a quiet Skip, shown on hover or focus
 * with a mouse and always on touch. Rows keep desktop density on a phone —
 * the 44px touch target is the invisible `touch-hit` area.
 */
export function LessonList({ lessons, stateOf, onStart, onSkip, showAbout = false, nextId }: LessonListProps) {
  const { t } = useTranslation("onboarding");
  return (
    <ul className="space-y-px" aria-label={t("card.lessons")}>
      {lessons.map((lesson) => {
        const state = stateOf(lesson.id);
        const label = t(state === "done" ? "lesson.state.done" : state === "skipped" ? "lesson.state.skipped" : "lesson.state.todo");
        const next = lesson.id === nextId;
        return (
          <li key={lesson.id} className="group/lesson relative flex items-center">
            <button
              type="button"
              onClick={() => onStart(lesson.id)}
              aria-label={t(state ? "lesson.replay" : "lesson.start", { title: lesson.title, state: label })}
              className={cn(
                "touch-hit relative flex min-w-0 flex-1 items-center gap-2.5 rounded-lg px-2 text-left text-[13px] transition-colors focus-ring hover:bg-[hsl(var(--hover-surface))]",
                showAbout ? "py-1.5" : "h-8",
                next && "bg-primary/[0.07] hover:bg-primary/[0.12]",
                // Room for the Skip button that overlays the row's end.
                !state && "pr-12",
              )}
            >
              <LessonMark state={state} next={next} />
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    "block truncate",
                    state ? "text-muted-foreground" : "font-medium text-foreground",
                    state === "done" && "line-through decoration-muted-foreground/40",
                  )}
                >
                  {lesson.title}
                </span>
                {showAbout ? (
                  <span className="block truncate text-xs text-muted-foreground">
                    {state === "skipped" ? t("lesson.state.skipped") : lesson.about}
                  </span>
                ) : null}
              </span>
            </button>
            {state ? null : (
              <button
                type="button"
                onClick={() => onSkip(lesson.id)}
                aria-label={t("lesson.skipLabel", { title: lesson.title })}
                className="touch-hit absolute right-1 rounded-md px-1.5 py-0.5 text-[11px] text-muted-foreground transition-opacity focus-ring hover:bg-muted hover:text-foreground [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover/lesson:opacity-100 [@media(hover:hover)]:group-focus-within/lesson:opacity-100 [--touch-hit-w:2.5rem]"
              >
                {t("lesson.skip")}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
