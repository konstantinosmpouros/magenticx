import { useCallback, useEffect, useLayoutEffect, useState } from "react";

import { findTargets, measureTargets } from "@/features/onboarding/lib/tourGeometry";
import type { ScreenRect, TourStep } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/** Frames the target is followed after a step starts, while the app animates into place (the sidebar opening). */
const FOLLOW_FRAMES = 45;
/** A step whose target has not appeared by then is reported missing (and skipped). */
export const TOUR_MISSING_MS = 500;

/**
 * Finds and follows one tour step's target. Before measuring it puts the UI
 * in the state the step talks about (the sidebar opened or closed), then
 * follows the target for a moment while that animates, and again on every
 * resize and scroll. The last box is kept across steps, so the spotlight
 * glides from one target to the next instead of blinking; `litStepId` says
 * which step the box belongs to.
 *
 * `missing` turns true for a step whose target never shows up within
 * TOUR_MISSING_MS (a button this account or screen doesn't have).
 */
export function useTourTarget(step: TourStep | null) {
  // The lit box, and the step it belongs to: until the new step's target is
  // found, the card keeps showing the step it is lit for.
  const [lit, setLit] = useState<{ rect: ScreenRect; stepId: string } | null>(null);
  const [missingId, setMissingId] = useState<string | null>(null);

  const locate = useCallback(() => {
    if (!step) return false;
    const box = measureTargets(findTargets(step));
    if (box) setLit({ rect: box, stepId: step.id });
    return box !== null;
  }, [step]);

  useLayoutEffect(() => {
    if (!step) return;
    if (step.sidebar !== undefined) useWorkspaceStore.getState().setSidebarOpen(step.sidebar);
    let frames = 0;
    let raf = 0;
    let found = false;
    const follow = () => {
      found = locate() || found;
      if (++frames < FOLLOW_FRAMES) raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    const giveUp = window.setTimeout(() => {
      if (!found && !locate()) setMissingId(step.id);
    }, TOUR_MISSING_MS);
    const onChange = () => void locate();
    window.addEventListener("resize", onChange);
    window.addEventListener("scroll", onChange, true);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(giveUp);
      window.removeEventListener("resize", onChange);
      window.removeEventListener("scroll", onChange, true);
    };
  }, [step, locate]);

  // A new step starts unknown, never "missing" from an earlier visit to it.
  useEffect(() => {
    setMissingId(null);
  }, [step]);

  return {
    rect: lit?.rect ?? null,
    litStepId: lit?.stepId ?? null,
    missing: step !== null && missingId === step.id,
  };
}
