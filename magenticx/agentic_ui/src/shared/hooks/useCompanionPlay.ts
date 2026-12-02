import { useCallback, useEffect, useRef, useState } from "react";

import type { CompanionAct } from "@/shared/lib/types";

/** How long each act plays (its CSS keyframes in styles/companion.css). */
const ACT_MS: Record<CompanionAct, number> = {
  hello: 1500,
  hop: 1100,
  roll: 1300,
  wiggle: 1000,
  peek: 2600,
  yawn: 2400,
  wink: 1100,
  sparkle: 1700,
  giggle: 900,
};

/** The acts it picks from at random (hello and giggle have their own cues). */
const RANDOM_ACTS: CompanionAct[] = ["hop", "roll", "wiggle", "peek", "yawn", "wink", "sparkle"];

/** The first act comes soon after it appears; the rest every few seconds. */
const FIRST_MS = 600;
const GAP_MIN_MS = 3500;
const GAP_MAX_MS = 7500;

type Options = {
  /** Off under reduced motion, or for a companion that is not playful. */
  enabled: boolean;
  /** Busy (any state but idle) or watching the user type: no random acts. */
  paused: boolean;
};

/**
 * The life of an idle companion: every few seconds a little act — a hop, a
 * roll, a wiggle, a peek at the text below, a yawn, a wink, a sparkle — never
 * the same one twice in a row, starting with a hello when it first appears.
 * `poke()` plays a giggle at once (hover or click). Acts only add a moment on
 * top of the state; they stop while the companion is busy or paused, and
 * while the tab is hidden.
 */
export function useCompanionPlay({ enabled, paused }: Options) {
  const [act, setAct] = useState<CompanionAct | null>(null);
  const actRef = useRef<CompanionAct | null>(null);
  const lastRef = useRef<CompanionAct | null>(null);
  const greetedRef = useRef(false);
  const endTimer = useRef(0);

  const play = useCallback((next: CompanionAct) => {
    window.clearTimeout(endTimer.current);
    actRef.current = next;
    lastRef.current = next;
    setAct(next);
    endTimer.current = window.setTimeout(() => {
      actRef.current = null;
      setAct(null);
    }, ACT_MS[next]);
  }, []);

  // The random acts while idle.
  useEffect(() => {
    if (!enabled || paused) return;
    let timer = 0;
    const schedule = (wait: number) => {
      timer = window.setTimeout(() => {
        if (!document.hidden && !actRef.current) {
          if (!greetedRef.current) {
            greetedRef.current = true;
            play("hello");
          } else {
            const choices = RANDOM_ACTS.filter((a) => a !== lastRef.current);
            play(choices[Math.floor(Math.random() * choices.length)] ?? "hop");
          }
        }
        schedule(GAP_MIN_MS + Math.random() * (GAP_MAX_MS - GAP_MIN_MS));
      }, wait);
    };
    schedule(greetedRef.current ? GAP_MIN_MS : FIRST_MS);
    return () => window.clearTimeout(timer);
  }, [enabled, paused, play]);

  // Busy or disabled: whatever act was playing ends at once.
  useEffect(() => {
    if (enabled && !paused) return;
    window.clearTimeout(endTimer.current);
    actRef.current = null;
    setAct(null);
  }, [enabled, paused]);

  useEffect(() => () => window.clearTimeout(endTimer.current), []);

  /** A poke (hover or click): a giggle, unless one is already playing. */
  const poke = useCallback(() => {
    if (!enabled || actRef.current === "giggle") return;
    play("giggle");
  }, [enabled, play]);

  return { act, poke };
}
