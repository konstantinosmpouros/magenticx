import { useCallback, useEffect, useLayoutEffect, useState } from "react";
import { useNavigate } from "react-router-dom";

import { findControl, findTargets, measureTargets } from "@/features/onboarding/lib/tourGeometry";
import { requestOpenSettings } from "@/shared/lib/consts";
import type { ScreenRect, TourStep } from "@/shared/lib/types";
import { useWorkspaceStore } from "@/shared/stores/workspaceStore";

/** Frames the target is followed after a step starts, while the app animates into place (the sidebar opening). */
const FOLLOW_FRAMES = 45;
/**
 * A step that first opens something (Settings on a section, another page, a
 * dialog) is followed longer: the panel or page loads its chunk and data and
 * grows in.
 */
const LONG_FOLLOW_FRAMES = 150;
/** A step whose target has not appeared by then is reported missing (and skipped). */
export const TOUR_MISSING_MS = 500;
/** The same for a step that first opens Settings, a page or a dialog. */
export const TOUR_SETTINGS_MISSING_MS = 4000;

/** Whether the browser is on `route` (its path and query, as a step names it). */
const isOn = (route: string) => `${window.location.pathname}${window.location.search}` === route;

/**
 * Finds and follows one tour step's target. Before measuring it puts the UI
 * in the state the step talks about (the sidebar opened or closed, Settings
 * opened on a section, the step's page, a dialog opened by pressing the
 * step's control), then follows the target for a moment while that animates,
 * and again on every resize and scroll. The target is scrolled into view once
 * (a field low in a dialog). The last box is kept across steps, so the
 * spotlight glides from one target to the next instead of blinking;
 * `litStepId` says which step the box belongs to.
 *
 * `missing` turns true for a step whose target never shows up within
 * TOUR_MISSING_MS (a button this account or screen doesn't have).
 */
export function useTourTarget(step: TourStep | null) {
  const navigate = useNavigate();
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
    if (step.settings) requestOpenSettings(step.settings);
    if (step.route && !isOn(step.route)) navigate(step.route);
    const long = Boolean(step.settings || step.route || step.click);
    const followFrames = long ? LONG_FOLLOW_FRAMES : FOLLOW_FRAMES;
    let frames = 0;
    let raf = 0;
    let found = false;
    let pressed = !step.click;
    let scrolled = false;
    const follow = () => {
      // The step's control (e.g. "New schedule") is pressed once its page is
      // there, and only while the target is not: Back into a step whose
      // dialog is still open must not press it again.
      if (!pressed && !findTargets(step).length) {
        const control = findControl(step.click as string);
        if (control) {
          control.click();
          pressed = true;
        }
      } else pressed = true;
      const here = locate();
      if (here && !scrolled) {
        findTargets(step)[0]?.scrollIntoView({ block: "nearest", inline: "nearest" });
        scrolled = true;
      }
      found = here || found;
      if (++frames < followFrames) raf = requestAnimationFrame(follow);
    };
    raf = requestAnimationFrame(follow);
    const giveUp = window.setTimeout(
      () => {
        if (!found && !locate()) setMissingId(step.id);
      },
      long ? TOUR_SETTINGS_MISSING_MS : TOUR_MISSING_MS,
    );
    const onChange = () => void locate();
    window.addEventListener("resize", onChange);
    window.addEventListener("scroll", onChange, true);
    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(giveUp);
      window.removeEventListener("resize", onChange);
      window.removeEventListener("scroll", onChange, true);
    };
  }, [step, locate, navigate]);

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
