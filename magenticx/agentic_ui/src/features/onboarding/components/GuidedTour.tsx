// The one tour engine, led by the pet: the first-visit welcome (TourLayer)
// and every Get started lesson (LessonTour) run on it with their own steps.
// Started from shadcn-tour (NiazMorshed2007/shadcn-tour, components/tour.tsx,
// MIT): its SVG-mask spotlight and the floating step card placed beside the
// target — no shadcn registry ships a tour. Made ours: the cut-out and the
// ring glide between targets instead of jumping, the card picks the side with
// room, the pet (the app's Companion) rides on the card and reacts, steps
// prepare the UI (the sidebar, Settings, the page, a dialog), targets are
// `data-tour` attributes, a step whose target is missing is skipped, and on a
// phone the card docks at the bottom. Tokens only: scrim, primary, card, border.
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { ArrowLeft, ArrowRight, X } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useTourTarget } from "@/features/onboarding/hooks/useTourTarget";
import { holeAround, placeCard, SCREEN_EDGE } from "@/features/onboarding/lib/tourGeometry";
import { useViewportWidth } from "@/shared/hooks/useViewportWidth";
import { PET_NAME } from "@/shared/lib/consts";
import type { TourStep } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Companion } from "@/shared/ui/companion";

/** Below this width the card docks at the bottom of the screen. */
const PHONE_WIDTH = 640;
/** The pause before the first step lights up (the pet landing, a menu closing). */
const START_DELAY_MS = 450;
/** How often the tour looks for its ready target before it starts. */
const READY_POLL_MS = 150;
/** How long the goodbye stays before the tour is gone. */
const GOODBYE_MS = 2600;
/** The spotlight's and card's glide between steps. */
const SPRING = { type: "spring", stiffness: 260, damping: 32, mass: 0.9 } as const;
const INSTANT = { duration: 0 } as const;

export type GuidedTourProps = {
  steps: TourStep[];
  /** A `data-tour` value the tour waits for before its first step (the chat's composer). */
  readyTarget?: string;
  /** The first step's quiet button: its label, and what it does (default: close). */
  skipLabel?: string;
  onSkip?: () => void;
  /** The forward button on the last step, unless the step names its own. */
  finishLabel?: string;
  /** The line the pet leaves with after the last step; none: the tour just ends. */
  goodbye?: string;
  /** A small label over the title (the lesson's name). */
  eyebrow?: string;
  /** The last step's forward button was pressed (before the goodbye). */
  onComplete?: () => void;
  /** The tour is gone: closed (✕, Skip, Esc) or finished (after the goodbye). */
  onExit: () => void;
};

/**
 * A pet-led spotlight tour over the workspace. Mounted by whoever owns the
 * tour (the welcome, a lesson) and unmounted after `onExit`.
 *
 * The scrim swallows clicks, so the app can't be used mid-tour; the card is
 * a modal dialog with its own keys (→ next, ← back, Esc close). A step may
 * open a Radix dialog under the tour (a lesson's "New schedule"): the layer
 * takes the pointer back from the dialog's `pointer-events: none` body and
 * keeps its presses from reaching the dialog's outside-click dismiss.
 */
export function GuidedTour({
  steps,
  readyTarget,
  skipLabel,
  onSkip,
  finishLabel,
  goodbye,
  eyebrow,
  onComplete,
  onExit,
}: GuidedTourProps) {
  const { t } = useTranslation("onboarding");
  const reduce = Boolean(useReducedMotion());
  const phone = useViewportWidth() < PHONE_WIDTH;
  const [index, setIndex] = useState(-1);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [finished, setFinished] = useState(false);
  const [cardSize, setCardSize] = useState({ width: 340, height: 180 });
  const cardRef = useRef<HTMLDivElement>(null);
  const maskId = `tour-hole-${useId().replace(/:/g, "")}`;
  const step = index >= 0 ? (steps[index] ?? null) : null;
  const { rect, litStepId, missing } = useTourTarget(step);
  // The card shows the step its light is on: the new step's words arrive with its glide.
  const shownIndex = steps.findIndex((s) => s.id === litStepId);
  const shown = shownIndex >= 0 ? steps[shownIndex] : null;

  // The tour waits a beat (and, when it names one, for its ready target).
  useEffect(() => {
    let poll = 0;
    const delay = window.setTimeout(
      () => {
        poll = window.setInterval(() => {
          if (readyTarget && !document.querySelector(`[data-tour="${readyTarget}"]`)) return;
          window.clearInterval(poll);
          setIndex(0);
        }, READY_POLL_MS);
      },
      reduce ? 0 : START_DELAY_MS,
    );
    return () => {
      window.clearTimeout(delay);
      window.clearInterval(poll);
    };
  }, [reduce, readyTarget]);

  const close = useCallback(() => {
    setIndex(-1);
    onExit();
  }, [onExit]);

  const skip = useCallback(() => {
    if (!onSkip) {
      close();
      return;
    }
    setIndex(-1);
    onSkip();
    onExit();
  }, [onSkip, onExit, close]);

  const done = useCallback(() => {
    setIndex(-1);
    onComplete?.();
    if (goodbye) setFinished(true);
    else onExit();
  }, [onComplete, onExit, goodbye]);

  useEffect(() => {
    if (!finished) return;
    const t = window.setTimeout(onExit, GOODBYE_MS);
    return () => window.clearTimeout(t);
  }, [finished, onExit]);

  const next = useCallback(() => {
    setDirection(1);
    if (index >= steps.length - 1) done();
    else setIndex(index + 1);
  }, [index, steps.length, done]);
  // A step inside Settings has no Back: the step before it is under the panel.
  const canGoBack = index > 0 && !step?.settings;
  const back = useCallback(() => {
    if (!canGoBack) return;
    setDirection(-1);
    setIndex((i) => Math.max(0, i - 1));
  }, [canGoBack]);

  // A step whose target isn't there (a button this account or screen doesn't
  // have) is skipped the way the user was going; off either end, the tour ends.
  useEffect(() => {
    if (!missing) return;
    const to = index + direction;
    if (to >= steps.length) done();
    else if (to < 0) {
      setDirection(1);
      setIndex(index + 1 < steps.length ? index + 1 : -1);
    } else setIndex(to);
  }, [missing, index, direction, steps.length, done]);

  useEffect(() => {
    if (index < 0) return;
    // Capture phase, and Esc marked handled: it closes the tour only, never
    // the Settings panel or dialog a step opened (they yield to a handled Esc).
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
      if (e.key === "ArrowRight") next();
      if (e.key === "ArrowLeft") back();
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [index, next, back, close]);

  const hasCard = Boolean(shown && rect && index >= 0);
  useLayoutEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    // The border box: contentRect leaves out the card's padding and border, and the card would overhang.
    const ro = new ResizeObserver(() => {
      const r = card.getBoundingClientRect();
      setCardSize({ width: r.width, height: r.height });
    });
    ro.observe(card);
    return () => ro.disconnect();
  }, [hasCard]);

  const viewport = { width: window.innerWidth, height: window.innerHeight };
  const hole = rect && shown ? holeAround(rect, shown.padding ?? 8, viewport) : null;
  const radius = Math.min(shown?.radius ?? 12, hole ? Math.min(hole.width, hole.height) / 2 : 12);
  const spot = hole && shown ? placeCard(hole, cardSize, shown.side ?? "bottom", viewport) : null;
  const cardAt = phone ? { top: viewport.height - cardSize.height - SCREEN_EDGE, left: SCREEN_EDGE } : spot;
  const glide = reduce ? INSTANT : SPRING;
  const last = index === steps.length - 1;

  return (
    <>
      <AnimatePresence>
        {hasCard && hole && cardAt && shown ? (
          <motion.div
            key="tour"
            // pointer-events-auto: a dialog a step opened sets `pointer-events: none` on <body>.
            className="pointer-events-auto fixed inset-0 z-[110]"
            // A press here must not reach a dialog's outside-press dismiss (it listens on the document).
            onPointerDown={(e) => e.stopPropagation()}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            {/* The scrim with the cut-out; clicks on it are swallowed, so the app can't be used mid-tour. */}
            <svg className="absolute inset-0 h-full w-full" aria-hidden="true">
              <defs>
                <mask id={maskId}>
                  <rect width="100%" height="100%" fill="white" />
                  <motion.rect
                    initial={false}
                    animate={{ x: hole.left, y: hole.top, width: hole.width, height: hole.height, rx: radius }}
                    transition={glide}
                    fill="black"
                  />
                </mask>
              </defs>
              <rect width="100%" height="100%" className="fill-scrim" mask={`url(#${maskId})`} />
            </svg>
            {/* The ring: its box glides between targets of different sizes, so it
                animates its size (one small element, composited with the mask). */}
            <motion.div
              aria-hidden="true"
              className="pointer-events-none absolute left-0 top-0 ring-2 ring-primary shadow-[0_0_0_6px_hsl(var(--primary)/0.18),0_0_32px_hsl(var(--primary)/0.35)]"
              initial={false}
              animate={{ x: hole.left, y: hole.top, width: hole.width, height: hole.height, borderRadius: radius }}
              transition={glide}
            />

            <motion.div
              ref={cardRef}
              role="dialog"
              aria-modal="true"
              aria-labelledby="tour-step-title"
              initial={false}
              animate={{ x: cardAt.left, y: cardAt.top }}
              transition={glide}
              className={cn(
                "absolute left-0 top-0 rounded-2xl border border-border bg-card p-4 pt-3 text-card-foreground shadow-2xl",
                phone ? "w-[calc(100vw-32px)]" : "w-[340px]",
              )}
            >
              <div className="flex items-start gap-3">
                <div className="-ml-1 -mt-0.5 shrink-0">
                  <Companion state={shown.pet ?? "idle"} size={phone ? 52 : 60} glow={false} reactive label={t("guide.companion", { pet: PET_NAME })} />
                  <p className="-mt-0.5 text-center text-[11px] font-medium text-muted-foreground" aria-hidden="true">
                    {PET_NAME}
                  </p>
                </div>
                <div className="min-w-0 flex-1 pt-1">
                  {eyebrow ? (
                    <p className="mb-0.5 text-[11px] font-medium uppercase tracking-wide text-primary">{eyebrow}</p>
                  ) : null}
                  <div className="flex items-center gap-2">
                    <AnimatePresence mode="popLayout" initial={false}>
                      <motion.h3
                        key={`t-${shown.id}`}
                        id="tour-step-title"
                        initial={{ opacity: 0, y: reduce ? 0 : 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: reduce ? 0 : -6 }}
                        transition={{ duration: 0.18 }}
                        className="flex-1 text-[15px] font-semibold leading-tight"
                      >
                        {shown.title}
                      </motion.h3>
                    </AnimatePresence>
                    <button
                      type="button"
                      onClick={close}
                      aria-label={t("guide.close")}
                      className="relative -mr-1.5 -mt-1 grid size-7 place-items-center rounded-full text-muted-foreground after:absolute after:-inset-2 hover:bg-muted hover:text-foreground focus-ring"
                    >
                      <X className="size-4" />
                    </button>
                  </div>
                  <AnimatePresence mode="popLayout" initial={false}>
                    <motion.div
                      key={`b-${shown.id}`}
                      initial={{ opacity: 0, filter: reduce ? "none" : "blur(3px)" }}
                      animate={{ opacity: 1, filter: reduce ? "none" : "blur(0px)" }}
                      exit={{ opacity: 0, filter: reduce ? "none" : "blur(3px)" }}
                      transition={{ duration: 0.2 }}
                      className="mt-1.5 text-sm leading-relaxed text-muted-foreground"
                    >
                      {typeof shown.body === "string" ? (
                        shown.body
                      ) : (
                        <ul className="mt-1 space-y-1.5">
                          {shown.body.map(({ icon: Icon, name, what }) => (
                            <li key={name} className="flex items-center gap-2.5">
                              <span className="grid size-7 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                                <Icon className="size-4" aria-hidden="true" />
                              </span>
                              <span>
                                <b className="font-medium text-foreground">{name}</b> — {what}
                              </span>
                            </li>
                          ))}
                        </ul>
                      )}
                    </motion.div>
                  </AnimatePresence>
                </div>
              </div>

              <div className="mt-4 flex items-center gap-2">
                <div
                  className="flex flex-1 items-center gap-1"
                  role="img"
                  aria-label={t("guide.stepOf", { current: shownIndex + 1, total: steps.length })}
                >
                  {steps.map((s, i) => (
                    <motion.span
                      key={s.id}
                      className={cn(
                        "h-1.5 rounded-full",
                        i === shownIndex ? "bg-primary" : i < shownIndex ? "bg-primary/40" : "bg-muted-foreground/25",
                      )}
                      initial={false}
                      animate={{ width: i === shownIndex ? 18 : 6 }}
                      transition={glide}
                    />
                  ))}
                </div>
                {canGoBack ? (
                  <Button variant="ghost" size="sm" onClick={back} className="h-8 px-2.5 text-muted-foreground" aria-label={t("guide.back")}>
                    <ArrowLeft className="size-4" />
                  </Button>
                ) : index === 0 ? (
                  <Button variant="ghost" size="sm" onClick={skip} className="h-8 px-2.5 text-xs text-muted-foreground">
                    {skipLabel ?? t("guide.skip")}
                  </Button>
                ) : null}
                <Button size="sm" onClick={next} className="h-8 gap-1.5 rounded-full px-3.5">
                  {step?.cta ?? (last ? (finishLabel ?? t("guide.finish")) : t("guide.next"))}
                  {last ? null : <ArrowRight className="size-3.5" />}
                </Button>
              </div>
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>

      {/* The goodbye: the pet cheers once over the composer, then leaves. */}
      <AnimatePresence>
        {finished && goodbye ? (
          <motion.div
            key="bye"
            role="status"
            className="pointer-events-none fixed inset-x-0 bottom-28 z-[110] flex justify-center"
            initial={reduce ? { opacity: 0 } : { opacity: 0, y: 30, scale: 0.8 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={reduce ? { opacity: 0 } : { opacity: 0, y: -40, scale: 0.9 }}
            transition={glide}
          >
            <div className="flex items-center gap-3 rounded-full border border-border bg-card py-2 pl-2 pr-5 text-card-foreground shadow-xl">
              <Companion state="happy" size={44} glow={false} label={t("guide.companion", { pet: PET_NAME })} />
              <span className="text-sm font-medium">{goodbye}</span>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </>
  );
}
