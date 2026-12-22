/**
 * The rig: plays acts and scenes on a pet through its stage, without knowing
 * what the pet is.
 *
 * - Channels (face, gaze, head lean, blink, fx, still) go on the stage root as
 *   `data-pet-*` attributes, and their values as `--pet-*` variables on the
 *   pet's elements marked `data-pet-vars` (the ones that read them: the
 *   variables don't inherit, so a write restyles those alone); the pet's CSS
 *   maps them onto its face. A state change goes to the owner (`onState`).
 * - A plan's body pose is sampled into Web Animations on the pet's
 *   `data-pet-part="body"` layer, with secondary motion derived from it: the
 *   face drags behind the body, the shadow shrinks as it rises, the halo
 *   follows. Extra tracks move props, the travel wrapper or headline letters.
 * - One clock animation times every plan, so a plan can be paused and seeked
 *   (filmstrips, tests), held until the pointer arrives, or cancelled
 *   gracefully: everything eases home from where it is.
 * - Its frame loop runs only while a plan plays (its cues and holds follow
 *   the clock). At rest nothing changes from frame to frame, so a change of
 *   `base`, a start, a stop and a plan's end each wake it for one frame.
 *   A loop running at rest made the browser run a main-thread frame every
 *   vsync, and in it restyle every CSS animation of the pet: in the perf lab
 *   the greeting pet at rest spent 347 ms of style per 3 s, 111 without.
 *
 * Under reduced motion it plays nothing; owners make static state changes.
 */
import { PET_EASE_HOME_MS, PET_GAZE_REACH } from "@/shared/lib/consts/petMotion";
import type { CompanionState } from "@/shared/lib/types/companion";
import type { PetChannels, PetEnv, PetHold, PetPlan, PetRun, PetScene } from "@/shared/lib/types/petMotion";

import { centre, clamp, resolve } from "./math";

const CHANNELS = ["face", "gaze", "head", "blink", "fx", "state", "still"] as const;
const STEP = 1000 / 60;

/** The channels when nothing drives them. */
const IDLE_CHANNELS: PetChannels = {
  face: null,
  gaze: null,
  head: null,
  blink: false,
  fx: null,
  state: null,
  still: false,
};

export class PetRig {
  private owned: PetChannels = { ...IDLE_CHANNELS };
  private current: { id: string; plan: PetPlan; clock: Animation; anims: Animation[]; done: (finished: boolean) => void } | null = null;
  private applied = new Map<string, string | null>();
  /** The pending frame's id, or 0 when the loop sleeps. */
  private frame = 0;
  private destroyed = false;
  /** The pet's `data-pet-vars` elements, found again when the pet re-renders them. */
  private varTargets: Element[] = [];
  private seeking = false;
  private holding: { hold: PetHold; since: number } | null = null;
  private held = new Set<PetHold>();

  /**
   * @param root   The stage root: the channels are written on it.
   * @param env    Builds the environment a plan is laid out against (measured when it starts).
   * @param onState A plan's state cue (or null: the owner's state again).
   * @param reducedMotion Plays nothing when true.
   */
  constructor(
    private root: HTMLElement,
    private env: () => PetEnv,
    private onState: (state: CompanionState | null) => void,
    private reducedMotion: boolean,
  ) {
    this.wake();
  }

  /** What the owner drives (hover, sleep); a running plan's cues override it channel by channel. */
  get base(): PetChannels {
    return this.owned;
  }

  set base(channels: PetChannels) {
    this.owned = channels;
    this.wake();
  }

  /** The id of what is playing, or null. */
  get busy() {
    return this.current?.id ?? null;
  }

  /** Stops everything for good (unmount). */
  destroy() {
    // First, so the stop below can't wake the loop again.
    this.destroyed = true;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.stop();
    this.clearChannels();
  }

  /** Plays an act or scene; resolves true when it ran to its end, false when skipped or ended early. */
  play(scene: PetScene, opts: { paused?: boolean } = {}): Promise<boolean> {
    return this.start(scene, opts)?.done ?? Promise.resolve(false);
  }

  /**
   * Starts an act or scene, or returns null when it can't play: reduced
   * motion, or a target it needs is missing.
   */
  start(scene: PetScene, opts: { paused?: boolean } = {}): PetRun | null {
    if (this.reducedMotion && !opts.paused) return null;
    // Stop first: the old plan's cleanup must restore page styles before the new one borrows them.
    this.stop();
    const env = this.env();
    const plan = scene.make(env);
    if (!plan) return null;
    this.seeking = !!opts.paused;
    this.held.clear();
    this.holding = null;
    const anims: Animation[] = [];
    const add = (el: Element | null, frames: Keyframe[], o?: KeyframeAnimationOptions) => {
      if (el) anims.push(el.animate(frames, { duration: plan.ms, easing: "linear", ...o }));
    };
    if (plan.body) this.bodyTracks(env, plan).forEach(([el, frames]) => add(el, frames));
    for (const track of plan.tracks ?? []) add(track.el, track.frames, track.options);

    const clock = env.root.animate([{ opacity: 1 }, { opacity: 1 }], { duration: plan.ms });
    plan.cues = [...(plan.cues ?? [])].sort((a, b) => a.at - b.at);
    const done = new Promise<boolean>((resolveDone) => {
      let settled = false;
      const finish = (finished: boolean) => {
        if (settled) return;
        settled = true;
        plan.cleanup?.();
        resolveDone(finished);
      };
      const running = { id: scene.id, plan, clock, anims, done: finish };
      this.current = running;
      if (opts.paused) [clock, ...anims].forEach((a) => a.pause());
      clock.finished
        .then(() => {
          if (this.current !== running) return;
          this.current = null;
          anims.forEach((a) => a.cancel());
          // One more frame: the channels go back to the base.
          this.wake();
          finish(true);
        })
        .catch(() => finish(false));
    });
    this.wake();
    return { done };
  }

  /** Shows the frame at t ms of what is playing (paused; filmstrips and tests). */
  seek(t: number) {
    const c = this.current;
    if (!c) return;
    this.seeking = true;
    for (const a of [c.clock, ...c.anims]) {
      a.pause();
      a.currentTime = t;
    }
    this.apply();
  }

  /** Ends what is playing at once. */
  stop() {
    const c = this.current;
    if (!c) return;
    this.endHold();
    this.current = null;
    c.anims.forEach((a) => a.cancel());
    c.clock.cancel();
    this.wake();
    c.done(false);
  }

  /** Ends what is playing gracefully: every moved element eases home from where it is. */
  cancel(ms = PET_EASE_HOME_MS) {
    const c = this.current;
    if (!c) return;
    this.endHold();
    // Read where everything is before cancelling: cancelling snaps it home.
    const now = c.anims.map((a) => {
      const el = (a.effect as KeyframeEffect).target as Element;
      const cs = getComputedStyle(el);
      return { el, transform: cs.transform, opacity: cs.opacity };
    });
    this.current = null;
    c.anims.forEach((a) => a.cancel());
    c.clock.cancel();
    for (const n of now) {
      n.el.animate([{ transform: n.transform, opacity: n.opacity }], {
        duration: ms,
        easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      });
    }
    this.wake();
    c.done(false);
  }

  /** Eases home when an element the plan moves has left the page (the headline re-rendered). */
  cancelIfDetached() {
    const c = this.current;
    if (c?.anims.some((a) => !((a.effect as KeyframeEffect | null)?.target as Element | null)?.isConnected)) this.cancel();
  }

  /** The body layer, face drag, shadow and halo, sampled from the plan's pose. */
  private bodyTracks(env: PetEnv, plan: PetPlan): [Element | null, Keyframe[]][] {
    const body = plan.body!;
    const n = Math.max(2, Math.ceil(plan.ms / STEP));
    const frames = { body: [] as Keyframe[], face: [] as Keyframe[], shadow: [] as Keyframe[], aura: [] as Keyframe[] };
    const drag = plan.drag ?? 0.32;
    // The shadow box is narrower than the body (44% vs 70% of the stage): its % differ.
    const shadowScale = env.geometry.size / 0.44;
    for (let i = 0; i <= n; i++) {
      const t = (i / n) * plan.ms;
      const offset = i / n;
      const p = resolve(body(t), plan.pivot);
      frames.body.push({ offset, transform: `translate(${p.x}%, ${p.y}%) rotate(${p.r}deg) scale(${p.sx}, ${p.sy})` });
      const c = centre(body(t), plan.pivot);
      const back = centre(body(Math.max(0, t - 80)), plan.pivot);
      const fdx = clamp((back.x - c.x) * drag * 0.6, -4, 4);
      const fdy = clamp((back.y - c.y) * drag, -5, 5);
      frames.face.push({ offset, transform: `translate(${fdx}%, ${fdy}%)` });
      const lift = Math.max(0, -c.y);
      const sh = plan.shadow
        ? plan.shadow(t)
        : { s: 1 - Math.min(0.5, lift * 0.016), o: 1 - Math.min(0.65, lift * 0.022), x: c.x };
      frames.shadow.push({ offset, transform: `translate(${sh.x * shadowScale}%, ${sh.ypx ?? 0}px) scale(${sh.s})`, opacity: sh.o });
      const g = plan.glow ? plan.glow(t) : 0;
      const aura: Keyframe = { offset, transform: `translate(${c.x}%, ${c.y}%) scale(${1 + lift * 0.004 + (p.sx - 1) * 0.4 + g * 0.22})` };
      if (plan.glow) aura.opacity = clamp(0.5 + g * 0.5, 0, 1);
      frames.aura.push(aura);
    }
    return [
      [env.part("body"), frames.body],
      [drag ? env.part("face") : null, frames.face],
      [env.part("shadow"), frames.shadow],
      [env.part("aura"), frames.aura],
    ];
  }

  /** Schedules a frame unless one is pending; never after `destroy`. */
  private wake() {
    if (this.destroyed || this.frame) return;
    this.frame = requestAnimationFrame(this.loop);
  }

  /** One frame of the loop; it keeps going only while a plan plays. */
  private loop = () => {
    this.frame = 0;
    this.apply();
    if (this.current) this.wake();
  };

  private endHold() {
    this.holding?.hold.stop?.();
    this.holding = null;
  }

  /** Holds: stop the clock at a hold's time until it is released. */
  private runHolds() {
    const c = this.current;
    if (!c || this.seeking || !c.plan.holds?.length) return;
    if (this.holding) {
      const { hold, since } = this.holding;
      if (hold.until() || performance.now() - since > hold.max) {
        this.endHold();
        for (const a of [c.clock, ...c.anims]) a.play();
      }
      return;
    }
    const t = Number(c.clock.currentTime ?? 0);
    const hold = c.plan.holds.find((h) => !this.held.has(h) && t >= h.at);
    if (!hold) return;
    this.held.add(hold);
    for (const a of [c.clock, ...c.anims]) {
      a.pause();
      a.currentTime = hold.at;
    }
    this.holding = { hold, since: performance.now() };
    hold.start?.();
  }

  /** The base channels with the running plan's cues laid over them, at the clock's time. */
  private channels(): PetChannels {
    const out = { ...this.base } as Record<string, unknown>;
    const c = this.current;
    if (c) {
      const t = Number(c.clock.currentTime ?? 0);
      for (const cue of c.plan.cues ?? []) {
        if (cue.at > t) break;
        for (const k of CHANNELS) {
          if (!(k in cue)) continue;
          const v = (cue as Record<string, unknown>)[k];
          out[k] = v === "base" ? (this.base as Record<string, unknown>)[k] : v;
        }
      }
    }
    const hold = this.holding?.hold.gaze?.();
    if (hold) out.gaze = hold;
    return out as PetChannels;
  }

  /**
   * The elements the `--pet-*` values go on. Looked up again when one has left
   * the page (the pet re-rendered), and the values written so far are copied
   * onto the new ones, since `set` only writes what changed.
   */
  private targets(): Element[] {
    if (this.varTargets.length && this.varTargets.every((el) => el.isConnected)) return this.varTargets;
    this.varTargets = [...this.root.querySelectorAll("[data-pet-vars]")];
    for (const [name, value] of this.applied) {
      if (name.startsWith("--") && value !== null) this.varTargets.forEach((el) => setVar(el, name, value));
    }
    return this.varTargets;
  }

  /** Writes a channel only when it changed (no style churn per frame). */
  private set(name: string, value: string | null) {
    if (this.applied.get(name) === value) return;
    this.applied.set(name, value);
    if (name.startsWith("--")) this.targets().forEach((el) => setVar(el, name, value));
    else if (value === null) this.root.removeAttribute(name);
    else this.root.setAttribute(name, value);
  }

  /** Takes every channel off the stage (unmount). */
  private clearChannels() {
    for (const name of [...this.applied.keys()]) {
      if (name === "state") continue;
      if (name.startsWith("--")) this.varTargets.forEach((el) => setVar(el, name, null));
      else this.root.removeAttribute(name);
    }
    this.applied.clear();
    this.varTargets = [];
  }

  /** One frame: holds, then the channels onto the stage. */
  private apply() {
    this.runHolds();
    const ch = this.channels();
    this.set("data-pet-playing", this.current?.id ?? null);
    this.set("data-pet-face", ch.face);
    this.set("data-pet-fx", ch.fx);
    this.set("data-pet-blink", ch.blink ? "" : null);
    this.set("data-pet-still", ch.still ? "" : null);
    this.set("data-pet-gaze", ch.gaze ? "" : null);
    this.set("--pet-gx", ch.gaze ? `${(ch.gaze[0] * PET_GAZE_REACH.x).toFixed(2)}px` : null);
    this.set("--pet-gy", ch.gaze ? `${(ch.gaze[1] * PET_GAZE_REACH.y).toFixed(2)}px` : null);
    this.set("data-pet-head", ch.head ? "" : null);
    this.set("--pet-hx", ch.head ? `${ch.head.x.toFixed(2)}%` : null);
    this.set("--pet-hy", ch.head ? `${ch.head.y.toFixed(2)}%` : null);
    this.set("--pet-hr", ch.head ? `${ch.head.r.toFixed(2)}deg` : null);
    this.set("--pet-hsx", ch.head ? ch.head.sx.toFixed(3) : null);
    this.set("--pet-hsy", ch.head ? ch.head.sy.toFixed(3) : null);
    const state = ch.state ?? null;
    if (this.applied.get("state") !== state) {
      this.applied.set("state", state);
      this.onState(state);
    }
  }
}

/** Sets (or, with null, removes) a CSS variable on an HTML or SVG element. */
function setVar(el: Element, name: string, value: string | null) {
  const style = (el as HTMLElement | SVGElement).style;
  if (value === null) style.removeProperty(name);
  else style.setProperty(name, value);
}
