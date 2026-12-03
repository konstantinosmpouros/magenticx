/**
 * When the pet plays a scene, and when it dozes off. Pure logic over an
 * injected clock and random source, so every rule can be tested without a DOM:
 *
 * - Scenes come from a shuffle bag: none repeats until all have played.
 * - The first scene plays after `firstIdle` with no input; after that one every
 *   `gap` (from the end of the last), and never sooner than `firstIdle` after
 *   the last input.
 * - Between scenes a calm filler (the look-around) may play, never more often
 *   than every `fillerEvery`, only after `fillerQuiet` of quiet and when the
 *   next scene is not about to start.
 * - Nothing starts while the user types or has a draft, a run is busy, the tab
 *   is hidden, the pointer is on the pet, it sleeps, or motion is reduced.
 * - A scene already playing runs to its end through pointer moves, clicks and
 *   the pointer on the pet; a key press, typing, a run or a hidden tab ease it
 *   home. Input resets every timer.
 * - After `sleepAfter` with no input it sleeps (not while typing or busy); any
 *   input wakes it. Under reduced motion it still sleeps and wakes; the owner
 *   shows that as a static state change.
 */
import type { PetConditions, PetInput, PetScene, PetSchedulerOptions } from "@/shared/lib/types/petMotion";

export class PetScheduler {
  private bag: PetScene[] = [];
  private conditions: PetConditions = { typing: false, busy: false, hidden: false, hovering: false };
  private playing: PetScene | null = null;
  private asleep = false;
  private lastInput: number;
  private nextSceneAt: number;
  private nextFillerAt: number;
  private sleepAt: number;
  private random: () => number;

  constructor(private opts: PetSchedulerOptions) {
    this.random = opts.random ?? Math.random;
    this.lastInput = opts.now;
    this.nextSceneAt = opts.now + this.roll(opts.config.firstIdle);
    this.nextFillerAt = opts.now + this.roll(opts.config.fillerEvery);
    this.sleepAt = opts.now + this.roll(opts.config.sleepAfter);
  }

  /** Whether it is asleep. */
  get isAsleep() {
    return this.asleep;
  }

  /** The id of the scene playing, or null. */
  get playingId() {
    return this.playing?.id ?? null;
  }

  /** A random value in a range. */
  private roll([lo, hi]: [number, number]) {
    return lo + this.random() * (hi - lo);
  }

  /** Whether anything keeps scenes away right now. */
  private get blocked() {
    const c = this.conditions;
    return this.opts.reducedMotion || this.asleep || c.typing || c.busy || c.hidden || c.hovering;
  }

  /** Input happened (or activity like a run): every timer starts over. */
  private resetIdle(now: number) {
    const { config } = this.opts;
    this.lastInput = now;
    this.nextSceneAt = Math.max(this.nextSceneAt, now + this.roll(config.firstIdle));
    this.nextFillerAt = Math.max(this.nextFillerAt, now + config.fillerQuiet);
    this.sleepAt = now + this.roll(config.sleepAfter);
  }

  /** Ends the playing scene gracefully. */
  private cancelPlaying() {
    if (!this.playing) return;
    this.playing = null;
    this.opts.handlers.cancel();
  }

  private wakeUp(now: number) {
    this.asleep = false;
    this.opts.handlers.wake();
    this.resetIdle(now);
  }

  /**
   * The user did something: the next scene waits. A scene already playing runs
   * to its end on a pointer move or a click — cutting it short made the pet
   * snap back mid-scene (whatever it held vanishing) every time the mouse came
   * back into the window or the user clicked anywhere. A key press still ends
   * it (the user is at work); typing, a run and a hidden tab end it through
   * `setConditions`.
   */
  input(now: number, kind: PetInput) {
    if (this.asleep) {
      this.wakeUp(now);
      return;
    }
    if (this.playing && kind === "key") this.cancelPlaying();
    this.resetIdle(now);
  }

  /**
   * What keeps scenes away changed. Typing, a run or a hidden tab end a
   * playing scene. The pointer on the pet only keeps the next one away: ending
   * the playing one made the pet ease home out from under the pointer, which
   * fired a leave and a wobble, and cut away whatever the scene held. Its
   * owner starts the hover once the scene ends. Typing or a run wakes it; when
   * they stop, the timers start over.
   */
  setConditions(now: number, next: Partial<PetConditions>) {
    const before = this.conditions;
    const c = (this.conditions = { ...before, ...next });
    if (this.playing && (c.typing || c.busy || c.hidden)) this.cancelPlaying();
    const active = c.typing || c.busy;
    if (active && this.asleep) this.wakeUp(now);
    else if ((before.typing && !c.typing) || (before.busy && !c.busy)) this.resetIdle(now);
  }

  /** The playing scene ended (on its own or cancelled by the owner). */
  ended(now: number) {
    const was = this.playing;
    this.playing = null;
    if (!was) return;
    const { config } = this.opts;
    if (was !== this.opts.filler) this.nextSceneAt = now + this.roll(config.gap);
    this.nextFillerAt = now + this.roll(config.fillerEvery);
  }

  /** Looks at the clock: sleep, a scene from the bag, or a filler. */
  tick(now: number) {
    if (this.asleep) return;
    const c = this.conditions;
    if (!c.typing && !c.busy && now >= this.sleepAt) {
      this.cancelPlaying();
      this.asleep = true;
      this.opts.handlers.sleep();
      return;
    }
    if (this.playing || this.blocked) return;
    if (now >= this.nextSceneAt) {
      this.playNext(now);
      return;
    }
    const { filler, config } = this.opts;
    if (
      filler &&
      now >= this.nextFillerAt &&
      now - this.lastInput >= config.fillerQuiet &&
      this.nextSceneAt - now > config.fillerQuiet
    ) {
      if (this.opts.handlers.play(filler)) this.playing = filler;
      else this.nextFillerAt = now + this.roll(config.fillerEvery);
    }
  }

  /** Plays the next scene from the bag; one that can't play (its target is missing) is skipped. */
  private playNext(now: number) {
    const total = this.opts.scenes.length;
    for (let tries = 0; tries < total; tries++) {
      if (!this.bag.length) this.bag = this.shuffled();
      const scene = this.bag.pop()!;
      if (this.opts.handlers.play(scene)) {
        this.playing = scene;
        return;
      }
    }
    this.nextSceneAt = now + this.roll(this.opts.config.gap);
  }

  /** A fresh bag: every scene once, in random order (Fisher-Yates). */
  private shuffled() {
    const out = [...this.opts.scenes];
    for (let i = out.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      [out[i], out[j]] = [out[j], out[i]];
    }
    return out;
  }
}
