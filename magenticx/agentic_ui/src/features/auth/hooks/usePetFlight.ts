import { useEffect, useRef, useState, type RefObject } from "react";

import {
  FIND_PET_MS,
  FLIGHT_GIVE_UP_MS,
  FLIGHT_MIN_WAIT_MS,
  FLIGHT_MS,
} from "@/features/auth/lib/welcome";
import type { ScreenRect } from "@/shared/lib/types";

/** How often the flight looks for the chat while it mounts under the sky. */
const POLL_MS = 100;
/** Under reduced motion the pet does not travel: a short fade-over instead. */
const REDUCED_FLIGHT_MS = 200;
/** Where the pet lands when the chat has no greeting pet: over the composer, this size. */
const COMPOSER_LANDING = { lift: 40, size: 48 };

const greetingPet = () => document.querySelector<HTMLElement>('[data-tour="greeting-pet"]');
const composer = () => document.querySelector<HTMLElement>('[data-tour="composer"]');

/** Ease-in-out cubic: the pet lifts off gently and settles gently. */
const ease = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);

/** Where the flight ends right now: the greeting pet's centre and layout size, else over the composer. */
function landingSpot(): { x: number; y: number; size: number } | null {
  const pet = greetingPet();
  if (pet && pet.offsetWidth > 0) {
    const r = pet.getBoundingClientRect();
    // offsetWidth, not the drawn box: the pet is still growing in when the chat opens.
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, size: pet.offsetWidth };
  }
  const shell = composer();
  if (!shell) return null;
  const c = shell.getBoundingClientRect();
  return { x: c.left + c.width / 2, y: c.top - COMPOSER_LANDING.lift, size: COMPOSER_LANDING.size };
}

type PetFlight = {
  /** The story's pet on the sky, where the flight starts. */
  petRef: RefObject<HTMLElement | null>;
  /** The flying copy, moved frame by frame. */
  flyRef: RefObject<HTMLElement | null>;
  /** True once the story has ended and the chat is being opened under the sky. */
  active: boolean;
  reduceMotion: boolean;
  /** Called once the pet sits on the greeting pet (or the chat never came). */
  onLanded: () => void;
};

/**
 * The pet's flight from the sky into the new chat (plan 49, sharp edge 2).
 * When `active`, it measures the story's pet, waits for the chat to mount
 * under the sky (its composer, and its greeting pet for up to FIND_PET_MS),
 * then moves the flying copy on every frame toward the greeting pet's live
 * box, so the landing is right whatever the layout does while the chat grows
 * in. The greeting pet hides itself while the welcome is "flying"
 * (GreetingPet reads the welcome store), so one pet carries on.
 *
 * Returns where the flying copy starts (drawn over the story's pet) and
 * whether it has taken off (the sky fades then).
 */
export function usePetFlight({ petRef, flyRef, active, reduceMotion, onLanded }: PetFlight) {
  const [from, setFrom] = useState<ScreenRect | null>(null);
  const [flying, setFlying] = useState(false);
  // The latest callback, read when the pet lands, so a new one never restarts the flight.
  const landed = useRef(onLanded);
  useEffect(() => {
    landed.current = onLanded;
  }, [onLanded]);

  useEffect(() => {
    if (!active) return;
    const start = petRef.current?.getBoundingClientRect();
    if (start) setFrom({ top: start.top, left: start.left, width: start.width, height: start.height });
    let raf = 0;
    const t0 = Date.now();
    const poll = window.setInterval(() => {
      const waited = Date.now() - t0;
      if (waited > FLIGHT_GIVE_UP_MS) {
        window.clearInterval(poll);
        landed.current();
        return;
      }
      if (waited < FLIGHT_MIN_WAIT_MS || !composer()) return;
      if (!greetingPet() && waited < FIND_PET_MS) return;
      window.clearInterval(poll);
      setFlying(true);
      const fly = flyRef.current;
      if (!start || !fly) {
        landed.current();
        return;
      }
      const t1 = performance.now();
      const duration = reduceMotion ? REDUCED_FLIGHT_MS : FLIGHT_MS;
      const [fx, fy] = [start.left + start.width / 2, start.top + start.height / 2];
      const step = (now: number) => {
        const k = Math.min(1, (now - t1) / duration);
        const spot = landingSpot();
        if (spot) {
          const e = reduceMotion ? 1 : ease(k);
          const scale = 1 + (spot.size / start.width - 1) * e;
          fly.style.transform = `translate(${(spot.x - fx) * e}px, ${(spot.y - fy) * e}px) scale(${scale})`;
        }
        if (k < 1) {
          raf = requestAnimationFrame(step);
          return;
        }
        landed.current();
      };
      raf = requestAnimationFrame(step);
    }, POLL_MS);
    return () => {
      window.clearInterval(poll);
      cancelAnimationFrame(raf);
    };
  }, [active, petRef, flyRef, reduceMotion]);

  return { from, flying };
}
