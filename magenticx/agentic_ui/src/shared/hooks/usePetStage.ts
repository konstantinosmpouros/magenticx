/**
 * Brings a pet stage (shared/ui/pet-stage.tsx) to life: a rig that plays on
 * it, a scheduler that picks scenes and sleep, what it notices on the page
 * (`aware`: shared/lib/pet-motion/awareness.ts), the page's input and the
 * pointer on the pet. The pet renders whatever state this returns (asleep, a
 * scene's cue) over its own.
 *
 * - Scenes play from a shuffle bag when the user is idle and not typing,
 *   never during a run, in a hidden tab, while asleep or under reduced motion
 *   (shared/lib/pet-motion/scheduler.ts has the full rules). One playing runs
 *   to its end through pointer moves, clicks and hover; a key press, typing
 *   or a run ease it home.
 * - Hover: the pet leans and squishes toward the pointer, smiling, its glow
 *   blooms and sparkles orbit it (the stage's `data-pet-hover`). While
 *   anything plays (a scene, an act, the leave wobble) the hover waits and
 *   starts when it ends, if the pointer is still on the pet: started over a
 *   scene, its lean fought the scene's own cues. Leaving gives a small wobble
 *   back; a click on the resting pet, a giggle.
 * - Long idle: it nods off and sleeps; any input wakes it with a startle.
 *   Under reduced motion both are plain state changes.
 */
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useReducedMotion } from "framer-motion";

import { COMPANION_PET_GEOMETRY, PET_MOVE_THRESHOLD_PX, PET_SCHEDULE, PET_TICK_MS } from "@/shared/lib/consts";
import { PetAwareness, PetRig, PetScheduler, giggle, hoverLean, hoverLeave, nodOff, trackPointer, wake } from "@/shared/lib/pet-motion";
import type { CompanionState, PetEnv, PetRun, PetScene, PetStageHandle, PetStageOptions } from "@/shared/lib/types";

export function usePetStage({ stageRef, scenes, filler, targets, busy, typing, aware = false }: PetStageOptions): PetStageHandle {
  const reduceMotion = useReducedMotion() ?? false;
  const [state, setState] = useState<CompanionState | null>(null);
  const [hover, setHover] = useState(false);
  const rigRef = useRef<PetRig | null>(null);
  const schedulerRef = useRef<PetScheduler | null>(null);
  const awareRef = useRef<PetAwareness | null>(null);
  const hoverRef = useRef(false);
  // Whether the pointer is on the pet and where, so a hover that waited for a
  // scene can start when it ends without another pointer event.
  const pointerRef = useRef({ over: false, x: 0, y: 0 });
  const startHoverRef = useRef<(x: number, y: number) => void>(() => undefined);
  // The latest props for the long-lived engine, without restarting it.
  const latest = useRef({ targets, busy, typing });
  useEffect(() => {
    latest.current = { targets, busy, typing };
  });

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    trackPointer();
    const now = () => performance.now();
    const env = (): PetEnv => {
      const rect = stage.getBoundingClientRect();
      return {
        root: stage,
        S: rect.width,
        geometry: COMPANION_PET_GEOMETRY,
        targets: latest.current.targets(),
        toStage: (x, y) => ({ x: x - rect.left, y: y - rect.top }),
        part: (name) => stage.querySelector<HTMLElement>(`[data-pet-part="${name}"]`),
        prop: (name) => stage.querySelector<HTMLElement>(`[data-pet-prop="${name}"]`),
      };
    };
    const rig = new PetRig(stage, env, setState, reduceMotion);
    // Only the resting pet notices the page: a run, sleep and the pointer on it come first.
    const awareness =
      aware && !reduceMotion
        ? new PetAwareness(rig, env, () => scheduler.isAsleep || latest.current.busy || pointerRef.current.over || !stage.offsetWidth)
        : null;
    // A hover that waited for what was playing starts once nothing plays.
    const resumeHover = () => {
      const p = pointerRef.current;
      if (p.over && !hoverRef.current && !rig.busy) startHoverRef.current(p.x, p.y);
    };
    // A scene the scheduler started tells it when it ends, however it ends.
    const started = (run: PetRun | null) => {
      run?.done.then(() => {
        scheduler.ended(now());
        resumeHover();
      });
      return !!run;
    };
    const scheduler = new PetScheduler({
      scenes,
      filler,
      config: PET_SCHEDULE,
      reducedMotion: reduceMotion,
      now: now(),
      handlers: {
        // A stage the layout hides (the greeting on a short window) plays nothing.
        play: (scene) => {
          if (!stage.offsetWidth) return false;
          // Its lean would fight the scene's own cues.
          awareness?.rest();
          return started(rig.start(scene));
        },
        cancel: () => rig.cancel(),
        sleep: () => {
          if (reduceMotion) {
            rig.base = { ...rig.base, state: "sleeping" };
            return;
          }
          awareness?.rest();
          void rig.play(nodOff).then(() => {
            if (scheduler.isAsleep) rig.base = { ...rig.base, state: "sleeping" };
          });
        },
        wake: () => {
          rig.base = { ...rig.base, state: null };
          if (!reduceMotion) void rig.play(wake);
        },
      },
    });
    scheduler.setConditions(now(), { busy: latest.current.busy, typing: latest.current.typing, hidden: document.hidden });
    rigRef.current = rig;
    schedulerRef.current = scheduler;
    awareRef.current = awareness;

    let last = { x: Number.NaN, y: Number.NaN };
    const onMove = (e: PointerEvent) => {
      if (Math.hypot(e.clientX - last.x, e.clientY - last.y) < PET_MOVE_THRESHOLD_PX) return;
      last = { x: e.clientX, y: e.clientY };
      scheduler.input(now(), "move");
      if (e.pointerType !== "touch") awareness?.move(now(), e.clientX, e.clientY, e.target);
    };
    // The composer's text field, wherever it is in the card right now.
    const field = (target: EventTarget | null) =>
      target instanceof HTMLTextAreaElement && latest.current.targets().composer?.contains(target) ? target : null;
    const onType = (e: Event) => {
      const el = field(e.target);
      if (el) awareness?.typed(now(), el);
    };
    const onFocus = (e: FocusEvent) => {
      if (field(e.target)) awareness?.focused(now());
    };
    const onPress = () => scheduler.input(now(), "press");
    const onKey = () => scheduler.input(now(), "key");
    const onVisibility = () => scheduler.setConditions(now(), { hidden: document.hidden });
    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerdown", onPress, { passive: true });
    window.addEventListener("wheel", onPress, { passive: true });
    window.addEventListener("keydown", onKey);
    if (awareness) {
      document.addEventListener("input", onType, { passive: true });
      document.addEventListener("focusin", onFocus);
    }
    document.addEventListener("visibilitychange", onVisibility);
    // The tick also starts a waiting hover after an act the scheduler didn't
    // start (the leave wobble, a persona's act).
    const timer = window.setInterval(() => {
      scheduler.tick(now());
      resumeHover();
      awareness?.update(now());
    }, PET_TICK_MS);
    // The headline re-renders (its quote rotates): a scene playing with its old
    // letters eases home instead of juggling nothing.
    const headline = latest.current.targets().headline;
    const observer = new MutationObserver(() => rig.cancelIfDetached());
    if (headline) observer.observe(headline, { childList: true, subtree: true });

    return () => {
      window.clearInterval(timer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerdown", onPress);
      window.removeEventListener("wheel", onPress);
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("input", onType);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      observer.disconnect();
      awareness?.destroy();
      rig.destroy();
      rigRef.current = null;
      schedulerRef.current = null;
      awareRef.current = null;
    };
  }, [stageRef, scenes, filler, reduceMotion, aware]);

  useEffect(() => {
    schedulerRef.current?.setConditions(performance.now(), { busy, typing });
  }, [busy, typing]);

  /** Hover on, once nothing plays (until then it waits: see `resumeHover`). */
  const startHover = useCallback(
    (x: number, y: number) => {
      const rig = rigRef.current;
      const stage = stageRef.current;
      if (!rig || !stage || rig.busy) return;
      hoverRef.current = true;
      setHover(true);
      awareRef.current?.rest();
      rig.base = { ...rig.base, face: "smile blush", head: reduceMotion ? null : hoverLean(stage.getBoundingClientRect(), x, y) };
    },
    [stageRef, reduceMotion],
  );
  useEffect(() => {
    startHoverRef.current = startHover;
  }, [startHover]);

  const handlers = useMemo<PetStageHandle["handlers"]>(
    () => ({
      onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
        pointerRef.current = { over: true, x: event.clientX, y: event.clientY };
        schedulerRef.current?.setConditions(performance.now(), { hovering: true });
        startHover(event.clientX, event.clientY);
      },
      onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
        pointerRef.current = { over: true, x: event.clientX, y: event.clientY };
        const rig = rigRef.current;
        const stage = stageRef.current;
        if (!rig || !stage) return;
        // What played has ended: hover takes over.
        if (!hoverRef.current) startHover(event.clientX, event.clientY);
        else if (!reduceMotion) rig.base = { ...rig.base, head: hoverLean(stage.getBoundingClientRect(), event.clientX, event.clientY) };
      },
      onPointerLeave: () => {
        pointerRef.current = { ...pointerRef.current, over: false };
        schedulerRef.current?.setConditions(performance.now(), { hovering: false });
        const rig = rigRef.current;
        if (!rig || !hoverRef.current) return;
        hoverRef.current = false;
        setHover(false);
        rig.base = { ...rig.base, face: null, head: null };
        if (!rig.busy) void rig.play(hoverLeave);
      },
      // Only the resting pet giggles: `play` stops what is playing outright,
      // so a click mid-scene snapped the pet back.
      onClick: () => {
        const rig = rigRef.current;
        if (rig && !rig.busy) void rig.play(giggle);
      },
    }),
    [stageRef, startHover, reduceMotion],
  );

  const react = useCallback((scene: PetScene) => {
    awareRef.current?.rest();
    void rigRef.current?.play(scene);
  }, []);

  return { state, hover, handlers, react };
}
