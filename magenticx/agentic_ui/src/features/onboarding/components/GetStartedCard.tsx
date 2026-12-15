// The Get started checklist, at the sidebar's foot under the Context row and
// just above the profile button: one short pet-led lesson per part of the app
// (lib/lessons). The pattern comes from the owner's Odrion ("Getting
// started"); the chrome is the sidebar's own — the profile card's rounded
// border on the open rail, the context row's ring on the collapsed one, with
// the platform's pet inside that ring — built from the app's Popover,
// Tooltip and SidebarMenu pieces.
import { useCallback, useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { useTranslation } from "react-i18next";

import { GetStartedProgress } from "@/features/onboarding/components/getstarted_parts/GetStartedProgress";
import { LessonList } from "@/features/onboarding/components/getstarted_parts/LessonList";
import { PetProgress } from "@/features/onboarding/components/getstarted_parts/PetProgress";
import { useLessonRun } from "@/features/onboarding/hooks/useLessonRun";
import { useLessonSignals, type LessonSignalInputs } from "@/features/onboarding/hooks/useLessonSignals";
import { useOnboarding } from "@/features/onboarding/hooks/useOnboarding";
import { LESSONS } from "@/features/onboarding/lib/lessons";
import type { OnboardingLessonId, OnboardingLessonState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { useWelcomeStore } from "@/shared/stores/welcomeStore";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { SidebarMenuButton, useSidebar } from "@/shared/ui/sidebar";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/shared/ui/tooltip";

const TOTAL = LESSONS.length;

/** The card's header: the pet in its progress ring, the title and "N of 7 done". */
function CardTitle({ settled, ringSize = 26 }: { settled: number; ringSize?: number }) {
  // One line: the pet in its ring, the title, and the count at the end.
  const { t } = useTranslation("onboarding");
  return (
    <>
      <PetProgress settled={settled} total={TOTAL} size={ringSize} />
      <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-foreground">
        {t("card.title")}
      </span>
      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
        {t("card.count", { settled, total: TOTAL })}
      </span>
    </>
  );
}

/**
 * The checklist, pinned at the rail's foot like a nav item: the platform's pet
 * in a ring that fills as lessons are settled, with "Get started" and "N/7"
 * when the rail is open. A click always opens the lessons panel beside it (on
 * a phone, above it), where each lesson starts its pet-led tour or is skipped.
 * Shown once the person's progress has loaded, while the welcome is over and
 * some lesson is still open.
 *
 * It also ticks lessons from the person's own data (`useLessonSignals`), once
 * per lesson per visit — a refused write is not retried in a loop. Once every
 * lesson is done or skipped it is gone for good: there is no Hide button and
 * no way to bring it back.
 */
export function GetStartedCard({ signals }: { signals: LessonSignalInputs }) {
  const { t } = useTranslation("onboarding");
  const reduce = Boolean(useReducedMotion());
  const { loaded, state, settled, settle } = useOnboarding();
  const welcoming = useWelcomeStore((s) => s.phase !== "idle");
  const startLesson = useLessonRun((s) => s.start);
  const { isMobile, state: railState, setOpenMobile } = useSidebar();
  const collapsed = !isMobile && railState === "collapsed";
  const [popoverOpen, setPopoverOpen] = useState(false);
  const detected = useLessonSignals(signals);
  // Gone for good once every lesson is done or skipped, and never offered
  // again: no Hide button, no way back.
  const visible = Boolean(loaded && state && !state.hidden && !welcoming && settled < TOTAL);

  // Ticks what the person has already done. `tried` keeps a refused write
  // (rolled back, toasted) from being sent again on every render.
  const tried = useRef(new Set<OnboardingLessonId>());
  useEffect(() => {
    if (!visible || !state) return;
    const changes: Partial<Record<OnboardingLessonId, OnboardingLessonState>> = {};
    for (const lesson of LESSONS) {
      if (lesson.doneBy !== "data" || !detected[lesson.id]) continue;
      if (state.lessons[lesson.id] === "done" || tried.current.has(lesson.id)) continue;
      tried.current.add(lesson.id);
      changes[lesson.id] = "done";
    }
    if (Object.keys(changes).length) settle(changes);
  }, [visible, state, detected, settle]);

  const start = useCallback(
    (id: OnboardingLessonId) => {
      setPopoverOpen(false);
      // On a phone the rail is a drawer over the page the lesson shows.
      if (isMobile) setOpenMobile(false);
      startLesson(id);
    },
    [isMobile, setOpenMobile, startLesson],
  );
  const skip = useCallback((id: OnboardingLessonId) => settle({ [id]: "skipped" }), [settle]);
  const stateOf = useCallback((id: OnboardingLessonId) => state?.lessons[id], [state]);

  const next = LESSONS.find((lesson) => !state?.lessons[lesson.id]);


  const enter = reduce ? { opacity: 0 } : { opacity: 0, y: 8 };
  return (
    <>
      <AnimatePresence initial={false}>
        {visible && state ? (
          <motion.li
            // One element across the rail's open/collapsed switch: keying it by the
            // rail state made it exit and re-enter (fade + slide) while the rail
            // was still resizing. It now animates only when it appears or hides;
            // the switch just swaps its content, like the rail's other items.
            key="get-started"
            data-sidebar="menu-item"
            data-tour="get-started"
            className="group/menu-item relative mb-1 list-none"
            initial={enter}
            animate={{ opacity: 1, y: 0, transition: { duration: 0.25, ease: "easeOut" } }}
            exit={{ ...enter, transition: { duration: 0.16, ease: "easeIn" } }}
          >
            {/* The same pinned row on the open and the collapsed rail: the pet in its
                progress ring (plus "Get started" and the count when open). A click
                always opens the lessons panel beside it. On the open rail the
                label fades in as the rail finishes widening (CSS, not Framer:
                the AnimatePresence above runs with initial={false}). */}
            <Popover open={popoverOpen} onOpenChange={setPopoverOpen}>
              <Tooltip>
                <TooltipTrigger asChild>
                  <PopoverTrigger asChild>
                    <SidebarMenuButton
                      size="lg"
                      aria-label={t("card.open", { settled, total: TOTAL })}
                      className={cn(
                        "!flex !h-10 items-center gap-2.5 rounded-xl bg-transparent py-0",
                        collapsed ? "px-1.5" : "px-1.5 data-[state=open]:bg-[hsl(var(--hover-surface))]",
                      )}
                    >
                      {/* Bigger on the collapsed rail (32px), smaller beside the label (28px): drawn
                          once at 32 and scaled, so the switch eases (200 ms, transform only)
                          instead of jumping. No easing under reduced motion. */}
                      <span
                        className={cn(
                          "-m-0.5 inline-flex shrink-0 transition-transform duration-200 ease-out motion-reduce:transition-none",
                          collapsed ? "scale-100" : "scale-[0.875]",
                        )}
                      >
                        <PetProgress settled={settled} total={TOTAL} size={32} />
                      </span>
                      {collapsed ? null : (
                        <span key="label" className="gs-card-fade-in flex min-w-0 flex-1 items-center gap-2">
                          <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
                            {t("card.title")}
                          </span>
                          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                            {t("card.count", { settled, total: TOTAL })}
                          </span>
                        </span>
                      )}
                    </SidebarMenuButton>
                  </PopoverTrigger>
                </TooltipTrigger>
                <TooltipContent side="right" hidden={popoverOpen || !collapsed}>
                  {t("card.tooltip", { settled, total: TOTAL })}
                </TooltipContent>
              </Tooltip>
              <PopoverContent
                side={isMobile ? "top" : "right"}
                align="end"
                sideOffset={12}
                className="w-80 p-2"
              >
                <div className="flex items-center gap-2 px-1.5 pb-1.5 pt-0.5">
                  <CardTitle settled={settled} />
                </div>
                <GetStartedProgress settled={settled} total={TOTAL} className="sr-only" />
                <LessonList
                  lessons={LESSONS}
                  stateOf={stateOf}
                  onStart={start}
                  onSkip={skip}
                  showAbout
                  nextId={next?.id}
                />
              </PopoverContent>
            </Popover>
          </motion.li>
        ) : null}
      </AnimatePresence>
    </>
  );
}
