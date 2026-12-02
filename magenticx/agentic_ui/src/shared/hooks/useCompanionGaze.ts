import { useEffect, useState, type RefObject } from "react";

import type { CompanionGaze, CompanionState } from "@/shared/lib/types";

/** States whose eyes are drawn open (pills), so they can blink and glance. */
const OPEN_EYES: ReadonlySet<CompanionState> = new Set(["idle", "listening", "speaking", "thinking", "muted", "sad"]);
/** States that look at you (or at the pointer) rather than wander. */
const ATTENTIVE: ReadonlySet<CompanionState> = new Set(["listening", "speaking", "muted"]);

const CENTER: CompanionGaze = { x: 0, y: 0 };
/** Where an idle companion glances: mostly ahead, now and then aside. */
const WANDER: CompanionGaze[] = [
  CENTER,
  CENTER,
  { x: -0.8, y: 0.1 },
  { x: 0.8, y: 0.1 },
  { x: -0.55, y: -0.5 },
  { x: 0.6, y: -0.45 },
  { x: 0.2, y: 0.6 },
];
/** The pointer reaches a full glance this many CSS px from the companion. */
const POINTER_REACH_PX = 320;

const between = (min: number, max: number) => min + Math.random() * (max - min);

type Options = {
  state: CompanionState;
  /** The companion's box, to aim the eyes at the pointer from its centre. */
  rootRef: RefObject<HTMLElement | null>;
  /** Eyes follow the pointer instead of wandering. */
  followPointer: boolean;
  /** Off under reduced motion: no blinks, eyes ahead. */
  enabled: boolean;
};

/**
 * The companion's eyes: when it blinks and where it looks. Blinks come at
 * natural, uneven intervals (now and then a double blink); an idle companion
 * glances around, an attentive one looks ahead, and with `followPointer` the
 * eyes track the pointer (one update per frame at most). Timers rather than
 * CSS keyframes, because a blink on a fixed loop reads as mechanical.
 */
export function useCompanionGaze({ state, rootRef, followPointer, enabled }: Options) {
  const [blinking, setBlinking] = useState(false);
  const [gaze, setGaze] = useState<CompanionGaze>(CENTER);
  const eyesOpen = OPEN_EYES.has(state);

  // Blinks: closed for ~130ms, at 2.2-5.5s apart; one in five is a double blink.
  useEffect(() => {
    if (!enabled || !eyesOpen) {
      setBlinking(false);
      return;
    }
    const timers: number[] = [];
    const blinkOnce = (after: number) => {
      timers.push(window.setTimeout(() => setBlinking(true), after));
      timers.push(window.setTimeout(() => setBlinking(false), after + 130));
    };
    const schedule = () => {
      const wait = between(2200, 5500);
      blinkOnce(wait);
      if (Math.random() < 0.2) blinkOnce(wait + 260);
      timers.push(window.setTimeout(schedule, wait + 600));
    };
    schedule();
    return () => timers.forEach((id) => window.clearTimeout(id));
  }, [enabled, eyesOpen]);

  // Gaze: the pointer, a wander, or straight ahead.
  useEffect(() => {
    if (!enabled || !eyesOpen) {
      setGaze(CENTER);
      return;
    }
    if (followPointer) {
      let frame = 0;
      const onMove = (event: PointerEvent) => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => {
          const box = rootRef.current?.getBoundingClientRect();
          if (!box) return;
          const dx = event.clientX - (box.left + box.width / 2);
          const dy = event.clientY - (box.top + box.height / 2);
          const clamp = (v: number) => Math.max(-1, Math.min(1, v / POINTER_REACH_PX));
          setGaze({ x: clamp(dx), y: clamp(dy) });
        });
      };
      window.addEventListener("pointermove", onMove, { passive: true });
      return () => {
        cancelAnimationFrame(frame);
        window.removeEventListener("pointermove", onMove);
      };
    }
    if (ATTENTIVE.has(state) || state !== "idle") {
      setGaze(CENTER);
      return;
    }
    let timer = 0;
    const wander = () => {
      setGaze(WANDER[Math.floor(Math.random() * WANDER.length)] ?? CENTER);
      timer = window.setTimeout(wander, between(1600, 4200));
    };
    timer = window.setTimeout(wander, between(800, 2000));
    return () => window.clearTimeout(timer);
  }, [enabled, eyesOpen, followPointer, rootRef, state]);

  return { blinking, gaze };
}
