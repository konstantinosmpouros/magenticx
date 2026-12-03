import { describe, expect, it } from "vitest";

import { PET_SCHEDULE } from "@/shared/lib/consts";
import { PetScheduler } from "@/shared/lib/pet-motion";
import type { PetScene, PetScheduleConfig } from "@/shared/lib/types";

/**
 * The greeting pet's scheduler (shared/lib/pet-motion/scheduler.ts): scenes
 * from a shuffle bag after idle time, paused while the user types, a run is
 * busy, the tab is hidden or the pointer is on the pet, never under reduced
 * motion; a playing scene runs to its end through pointer moves, clicks and
 * hover, and eases home on a key press, typing, a run or a hidden tab; a long
 * idle puts it to sleep and input wakes it.
 */

const scene = (id: string): PetScene => ({ id, label: id, make: () => null });
const SCENES = ["a", "b", "c", "d", "e"].map(scene);
const FILLER = scene("look");
// Fixed timings (no randomness in the ranges) so each rule's moment is exact.
const CONFIG: PetScheduleConfig = {
  firstIdle: [8000, 8000],
  gap: [15000, 15000],
  sleepAfter: [45000, 45000],
  fillerEvery: [8000, 8000],
  fillerQuiet: 4000,
};

/** A scheduler with recording handlers; `skip` ids can't play. */
function setup(opts: { reducedMotion?: boolean; filler?: PetScene; skip?: string[]; random?: () => number } = {}) {
  const log: string[] = [];
  const scheduler = new PetScheduler({
    scenes: SCENES,
    filler: opts.filler,
    config: CONFIG,
    reducedMotion: opts.reducedMotion ?? false,
    now: 0,
    random: opts.random ?? (() => 0.5),
    handlers: {
      play: (s) => {
        if (opts.skip?.includes(s.id)) return false;
        log.push(`play:${s.id}`);
        return true;
      },
      cancel: () => log.push("cancel"),
      sleep: () => log.push("sleep"),
      wake: () => log.push("wake"),
    },
  });
  return { scheduler, log };
}

/** Ticks from `from` to `to` (inclusive) every 250 ms, like the hook's timer. */
function run(scheduler: PetScheduler, from: number, to: number) {
  for (let t = from; t <= to; t += 250) scheduler.tick(t);
}

const plays = (log: string[]) => log.filter((l) => l.startsWith("play:")).map((l) => l.slice(5));

describe("PetScheduler", () => {
  it("plays the first scene after firstIdle with no input, then one per gap", () => {
    const { scheduler, log } = setup();
    run(scheduler, 0, 7750);
    expect(plays(log)).toEqual([]);
    scheduler.tick(8000);
    expect(plays(log)).toHaveLength(1);
    scheduler.ended(13000);
    run(scheduler, 13000, 27750);
    expect(plays(log)).toHaveLength(1);
    scheduler.tick(28000);
    expect(plays(log)).toHaveLength(2);
  });

  it("draws from a shuffle bag: no scene repeats until every one has played", () => {
    let seed = 7;
    const random = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    const { scheduler, log } = setup({ random });
    let t = 0;
    for (let i = 0; i < SCENES.length * 3; i++) {
      // A key now and then keeps it awake; each scene then comes firstIdle later.
      scheduler.input(t, "key");
      t += 8000;
      scheduler.tick(t);
      scheduler.ended(t);
      t += 15000;
    }
    const order = plays(log);
    expect(order).toHaveLength(15);
    for (let round = 0; round < 3; round++) {
      expect(new Set(order.slice(round * 5, round * 5 + 5)).size).toBe(5);
    }
  });

  it("skips a scene that can't play (its target is missing) and plays the next", () => {
    const { scheduler, log } = setup({ skip: ["a", "b", "c", "d"] });
    scheduler.tick(8000);
    expect(plays(log)).toEqual(["e"]);
  });

  it("plays nothing while the user types, a run is busy, the tab is hidden or the pointer is on it", () => {
    for (const key of ["typing", "busy", "hidden", "hovering"] as const) {
      const { scheduler, log } = setup();
      scheduler.setConditions(0, { [key]: true });
      run(scheduler, 0, 30000);
      expect(plays(log), key).toEqual([]);
      scheduler.setConditions(30000, { [key]: false });
      run(scheduler, 30000, 44000);
      expect(plays(log).length, key).toBe(1);
    }
  });

  it("never plays a scene under reduced motion, but still sleeps and wakes", () => {
    const { scheduler, log } = setup({ reducedMotion: true, filler: FILLER });
    run(scheduler, 0, 45000);
    expect(plays(log)).toEqual([]);
    expect(log).toContain("sleep");
    scheduler.input(46000, "move");
    expect(log.at(-1)).toBe("wake");
  });

  it("lets a playing scene finish on a pointer move or a click, and eases it home on a key press", () => {
    const calm = setup();
    calm.scheduler.tick(8000);
    calm.scheduler.input(9000, "move");
    calm.scheduler.input(9200, "press");
    expect(calm.log).toEqual([`play:${plays(calm.log)[0]}`]);
    calm.scheduler.input(9500, "key");
    expect(calm.log.at(-1)).toBe("cancel");
  });

  it("still pushes the next scene back on every input", () => {
    const { scheduler, log } = setup();
    scheduler.tick(8000);
    scheduler.ended(9000);
    const before = plays(log).length;
    for (let t = 9000; t < 30000; t += 1000) {
      scheduler.input(t, "move");
      scheduler.tick(t + 500);
    }
    expect(plays(log).length).toBe(before);
  });

  it("ends a playing scene when the user starts typing, a run starts or the tab hides", () => {
    for (const key of ["typing", "busy", "hidden"] as const) {
      const { scheduler, log } = setup();
      scheduler.tick(8000);
      scheduler.setConditions(8500, { [key]: true });
      expect(log.at(-1), key).toBe("cancel");
    }
  });

  it("lets a playing scene finish when the pointer comes onto the pet, and starts no other while it stays", () => {
    const { scheduler, log } = setup();
    scheduler.tick(8000);
    scheduler.setConditions(8500, { hovering: true });
    expect(log).not.toContain("cancel");
    expect(scheduler.playingId).toBe(plays(log)[0]);
    scheduler.ended(10000);
    run(scheduler, 10000, 40000);
    expect(plays(log).length).toBe(1);
  });

  it("falls asleep after sleepAfter with no input, plays nothing asleep, and input wakes it", () => {
    const { scheduler, log } = setup();
    scheduler.tick(8000);
    scheduler.ended(13000);
    run(scheduler, 13000, 45000);
    expect(log.at(-1)).toBe("sleep");
    expect(scheduler.isAsleep).toBe(true);
    const before = plays(log).length;
    run(scheduler, 45000, 120000);
    expect(plays(log).length).toBe(before);
    scheduler.input(121000, "press");
    expect(log.at(-1)).toBe("wake");
    expect(scheduler.isAsleep).toBe(false);
    // Waking resets the timers: the next scene comes firstIdle later.
    scheduler.tick(128750);
    expect(plays(log).length).toBe(before);
    scheduler.tick(129000);
    expect(plays(log).length).toBe(before + 1);
  });

  it("doesn't fall asleep while the user types or a run is busy", () => {
    const { scheduler, log } = setup();
    scheduler.setConditions(0, { busy: true });
    run(scheduler, 0, 90000);
    expect(log).not.toContain("sleep");
  });

  it("fills the gaps with the look-around, never more often than fillerEvery and never just before a scene", () => {
    const { scheduler, log } = setup({ filler: FILLER });
    scheduler.tick(8000);
    scheduler.ended(12000);
    // Next scene at 27000; the filler may come from 20000 on (12000 + 8000).
    run(scheduler, 12000, 19750);
    expect(plays(log).filter((p) => p === "look")).toEqual([]);
    scheduler.tick(20000);
    expect(plays(log).at(-1)).toBe("look");
    scheduler.ended(22800);
    // 22800 + 8000 > 27000 - 4000: too close to the next scene, so none.
    run(scheduler, 22800, 26750);
    expect(plays(log).filter((p) => p === "look")).toHaveLength(1);
  });

  it("ships timings in the ranges the greeting promises", () => {
    expect(PET_SCHEDULE.firstIdle).toEqual([8000, 12000]);
    expect(PET_SCHEDULE.gap).toEqual([15000, 25000]);
    expect(PET_SCHEDULE.sleepAfter).toEqual([45000, 60000]);
    expect(PET_SCHEDULE.fillerEvery[0]).toBeGreaterThanOrEqual(8000);
  });
});
