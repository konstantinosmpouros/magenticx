/**
 * One living character: a body with named joints (body.ts), played by the shared poses.
 * No React in here: the mobile app can use the same file.
 */
import * as THREE from "three";

import { Body } from "./body";
import { Effects, type EffectColors } from "./effects";
import type { CharacterId } from "./fluffs";
import { EYE } from "./fur";
import {
  clamp,
  ease,
  LOOKS,
  REST,
  type AvatarState,
  type EyeShape,
  type MouthShape,
  type Pose,
  type Tone,
} from "./poses";
import { SIZE } from "./shapes";
import { buildGlasses, buildHat, type Look } from "./wardrobe";

const rad = THREE.MathUtils.degToRad;
const damp = THREE.MathUtils.damp;
const POSE_KEYS = Object.keys(REST) as (keyof Pose)[];
/** The body follows its pose on springs, so it overshoots a little and settles. The face does not: a blink is quick. */
const SPRUNG: Partial<Record<keyof Pose, [stiffness: number, damping: number]>> = {
  hop: [420, 30],
  squash: [380, 24],
  yaw: [190, 19],
  pitch: [210, 18],
  roll: [180, 16],
  armL: [230, 17],
  armR: [230, 17],
  swingL: [190, 19],
  swingR: [190, 19],
  ball: [170, 13],
  slide: [220, 22],
  legs: [300, 24],
  browY: [330, 20],
  browTilt: [330, 22],
};

/** How far each side of the crown drops, and how far both tip forward, in degrees: a tip, two bumps or a lick
 *  of hair, whatever stands up there says the rest. A single one follows the right. */
type Crown = [l: number, r: number, forward: number];
function crownOf(state: AvatarState, time: number, loud: number, ball: number): Crown {
  const beat = Math.sin(time * 5.5);
  switch (state) {
    case "listening":
      return [-13, -13, 12 + 12 * loud];
    case "thinking":
      return [-9, 27 + 4 * beat, 4];
    case "speaking":
      return [4 - 16 * loud, 4 - 16 * loud, 5];
    case "happy":
      return [-10 + 7 * beat, -10 - 7 * beat, 4];
    case "surprised":
      return [-17, -17, -10];
    case "sleeping":
      return [44, 44, 10];
    case "waking":
      return [40 - 54 * ball, 40 - 54 * ball, 0];
    case "muted":
      return [22, 22, 6];
    case "sad":
      return [58, 58, 16];
    case "wave":
      return [-4, 14 + 26 * Math.sin(time * 10), 0];
    case "dance":
      return [16 * beat, -16 * beat, 0];
    case "carried":
      return [20, 20, -8];
    default: // now and then a flick
      return [0, 20 * Math.max(0, Math.sin(time * 1.57 + 1)) ** 40 * Math.sin(time * 30), 0];
  }
}

export class Avatar {
  readonly group = new THREE.Group(); // where it stands and which way it faces
  readonly fx: Effects;
  state: AvatarState = "idle";
  readonly model: THREE.Object3D;
  walk = 0;
  stride = 0;
  travel = 0;
  bank = 0;
  jelly = 0;
  /** 0..1: sitting down, and the leg of a kick. */
  sit = 0;
  kick = 0;
  clock = 0;
  /** How many layers of fur: set before one is made, fewer on a phone. */
  static layers = 32;
  /** Set while something holds it up in the air. */
  held: THREE.Vector3 | null = null;
  gravity = 1;
  tone: Tone = "plain";
  onLand: ((speed: number) => void) | null = null;
  /** Set to walk there; cleared on arrival. */
  goal: THREE.Vector3 | null = null;
  speed = 1.25;
  onArrive: (() => void) | null = null;

  private body: Body;
  private rest = new Map<THREE.Object3D, { p: THREE.Vector3; s: THREE.Vector3 }>();
  private pose: Pose = { ...REST };
  private speedOf: Record<string, number> = {};
  private sway = new THREE.Vector2();
  private swayV = new THREE.Vector2(); // hanging: it swings like a bell
  private last = new THREE.Vector3();
  private airV = 0;
  private leap: {
    from: THREE.Vector3;
    to: THREE.Vector3;
    t: number;
    time: number;
    sit: boolean;
    done?: () => void;
  } | null = null;
  private perch: { radius: number } | null = null; // what it sits on
  private upright = new THREE.Group();
  private eased = new Map<string, number>();
  private dt = 0;
  private crown = { l: 0, r: 0, f: 0, vl: 0, vr: 0 };
  private hatOn: THREE.Object3D | null = null;
  private glassesOn: THREE.Object3D | null = null;
  private lipsNow: [number, number] = [1, 0.3];
  private from: Pose = { ...REST };
  private since = 0;
  private time = Math.random() * 4;
  private eyes: EyeShape = "open";
  private mouth: MouthShape = "smile";
  private eyeLid = 1;
  private lip = 1;
  private heading = 0;
  private look = new THREE.Vector2();
  private jellyV = 0;
  private level = 0;

  constructor(
    readonly id: CharacterId,
    colors: EffectColors,
  ) {
    this.body = new Body(id, Avatar.layers);
    this.model = this.body.root;
    for (const o of this.body.joints.values())
      this.rest.set(o, { p: o.position.clone(), s: o.scale.clone() });
    this.upright.add(this.model);
    this.group.add(this.upright);
    this.top = this.body.plan.top * SIZE + 0.12;
    this.face = this.body.plan.eyes * SIZE;
    this.fx = new Effects(0.96, colors);
  }

  /** Where the bubble hangs, the height of its face, and the room it needs around itself. */
  readonly top: number;
  readonly face: number;
  readonly radius = 0.72;
  get sitting() {
    return this.perch !== null;
  }
  get busy() {
    return this.leap !== null;
  }
  get airborne() {
    return this.held !== null || (!this.perch && !this.leap && this.group.position.y > 0.02);
  }

  /** A number that a body keeps for itself and moves gently: curling up, putting something down. */
  ease(key: string, to: number, rate = 5) {
    const v = damp(this.eased.get(key) ?? to, to, rate, this.dt);
    this.eased.set(key, v);
    return v;
  }

  /** The crown follows on springs, and flaps when the body jolts. */
  private flap([l, r, f]: Crown, dt: number, calm: boolean) {
    const e = this.crown,
      { plan, fur } = this.body,
      jolt = calm ? 0 : -150 * this.jelly - 9 * (this.speedOf.hop ?? 0),
      hat = this.hatOn && !plan.hat.fold ? 22 : 0; // two bumps make room for it
    const h = Math.min(dt, 0.033);
    e.vl = (e.vl + 260 * (l + jolt + hat - e.l) * h) * Math.exp(-15 * h);
    e.l = clamp(e.l + e.vl * h, -60, 78);
    e.vr = (e.vr + 260 * (r + jolt + hat - e.r) * h) * Math.exp(-15 * h);
    e.r = clamp(e.r + e.vr * h, -60, 78);
    e.f = damp(e.f, f, 9, dt);
    fur.crown(rad(e.l), rad(e.f), rad(e.r), rad(e.f));
  }
  /** A foot: up, forwards, and how far the toes point down. */
  foot(side: "l" | "r", up: number, on: number, toes: number) {
    this.put(`foot_${side}`, 0, up);
    const o = this.node(`foot_${side}`);
    o.position.z = this.rest.get(o)!.p.z + on;
    o.rotation.x = rad(toes);
  }

  /** Its hat and glasses. */
  wear(look: Look) {
    const { plan, fur } = this.body,
      lean = this.node("lean"),
      eye = this.at("eye_r").p;
    this.hatOn?.removeFromParent();
    this.glassesOn?.removeFromParent();
    this.hatOn = buildHat(look.hat);
    fur.fold(this.hatOn && plan.hat.fold ? (plan.hat.y + 0.03) * SIZE : null);
    if (this.hatOn) {
      this.hatOn.position.set(0, plan.hat.y * SIZE - lean.position.y, 0);
      this.hatOn.scale.setScalar((plan.hat.size * SIZE) / 0.6);
      lean.add(this.hatOn);
    }
    this.glassesOn = buildGlasses(look.glasses, eye.x, EYE.r * SIZE);
    if (this.glassesOn) {
      this.glassesOn.position.set(0, eye.y, eye.z + EYE.r * SIZE * 0.62);
      lean.add(this.glassesOn);
    }
    this.poke(0.8);
  }

  // -- what the outside world tells it
  setState(next: AvatarState) {
    if (next === this.state) return;
    this.from = { ...this.pose };
    this.state = next;
    this.since = 0;
  }

  /** A poke: the body wobbles like jelly. */
  poke(force = 1) {
    this.jellyV += 0.9 * force;
  }

  /** How many of the screen's dots a unit takes, where it stands: far away, simpler fur will do. */
  detail(px: number) {
    this.body.fur.detail(px);
  }
  /** World point over its head (the speech bubble's anchor). */
  head(out: THREE.Vector3) {
    return out.set(
      this.group.position.x,
      this.group.position.y +
        this.top +
        (this.hatOn ? 0.22 : 0) +
        0.24 * this.pose.hop -
        0.17 * this.sit,
      this.group.position.z,
    );
  }

  // -- joints
  node(name: string) {
    const n = this.body.joints.get(name);
    if (!n) throw new Error(`${this.id} has no joint "${name}"`);
    return n;
  }
  private at(name: string) {
    return this.rest.get(this.node(name))!;
  }
  put(name: string, dx: number, dy: number, sx = 1, sy = sx, sz = sx) {
    const o = this.node(name),
      r = this.rest.get(o)!;
    o.position.set(r.p.x + dx, r.p.y + dy, r.p.z);
    o.scale.set(r.s.x * sx || 1e-4, r.s.y * sy || 1e-4, r.s.z * sz || 1e-4);
    o.visible = Math.abs(sx) > 1e-3 && Math.abs(sy) > 1e-3;
  }
  turn(name: string, pitch: number, roll: number, yaw: number) {
    this.node(name).rotation.set(rad(pitch), rad(yaw), rad(-roll), "YZX");
  }
  squash(s: number) {
    this.model.scale.set(1 - s / 2, 1 + s, 1 - s / 2);
  }

  // -- one frame
  update(
    dt: number,
    input: { level: number; watch: THREE.Vector3 | null; camera: THREE.Camera; calm: boolean },
  ) {
    const { watch, camera, calm } = input;
    this.time += calm ? 0 : dt;
    this.clock = this.time;
    this.dt = dt;
    this.kick = damp(this.kick, 0, 7, dt);
    this.sit = damp(this.sit, this.perch && !this.leap && this.state !== "carried" ? 1 : 0, 9, dt);
    this.since += dt;
    this.level = damp(this.level, input.level, 26, dt);
    if (this.flight(dt, calm)) this.steer(dt, camera);

    // the pose, eased from wherever the body was when the state changed
    const look = LOOKS[this.state]({
      t: (this.time / 4) % 1,
      since: this.since,
      level: this.level,
      tone: this.tone,
    });
    const k = ease(this.since / 0.34);
    for (const n of POSE_KEYS) {
      const to = look.pose[n] ?? REST[n],
        spring = calm ? undefined : SPRUNG[n];
      if (!spring) {
        this.pose[n] = this.from[n] + (to - this.from[n]) * k;
        continue;
      }
      const h = dt / 2; // two small steps keep the stiff ones steady
      for (let i = 0; i < 2; i++) {
        const v =
          (this.speedOf[n] ?? 0) +
          (spring[0] * (to - this.pose[n]) - spring[1] * (this.speedOf[n] ?? 0)) * h;
        this.speedOf[n] = v;
        this.pose[n] += v * h;
      }
    }
    if (this.pose.hop < 0) {
      this.poke(0.12 * Math.min(3, -(this.speedOf.hop ?? 0)));
      this.pose.hop = 0;
      this.speedOf.hop = 0;
    }
    const p = { ...this.pose };

    // the head follows what it watches, more while it is calm and less while it acts
    const want = this.watchAngles(watch);
    const attention =
      this.state === "sleeping"
        ? 0
        : this.state === "thinking"
          ? 0.25
          : ["happy", "dance"].includes(this.state)
            ? 0.4
            : 1;
    this.look.x = damp(this.look.x, want.x * attention, 7, dt);
    this.look.y = damp(this.look.y, want.y * attention, 7, dt);
    p.yaw += this.look.x * 24;
    p.pitch -= this.look.y * 11;
    p.gx = clamp(p.gx + this.look.x * 0.9, -1.1, 1.1);
    p.gz = clamp(p.gz + this.look.y * 0.9, -1.1, 1.1);
    if (this.walk > 0.05) {
      p.armL *= 1 - 0.7 * this.walk;
      p.armR *= 1 - 0.7 * this.walk;
    }

    // jelly: a small spring, pushed by pokes and landings
    this.jellyV += (-190 * this.jelly - 11 * this.jellyV) * dt;
    this.jelly = clamp(this.jelly + this.jellyV * dt, -0.24, 0.24);

    if (this.hatOn)
      this.hatOn.rotation.set(
        -0.08 + 1.1 * this.jelly,
        0,
        0.09 + 0.7 * this.jelly - rad(this.pose.roll) * 0.25,
      );
    // hanging from above, it swings around its head; otherwise it stands
    const hang = damp(this.hang, this.held ? 1 : 0, 9, dt),
      h = this.top * hang;
    this.hang = hang;
    this.upright.rotation.set(this.sway.y, 0, -this.sway.x, "YXZ");
    this.upright.position.set(p.slide, 0, 0);
    if (h > 0.001)
      this.upright.position.add(
        new THREE.Vector3(0, h, 0).sub(
          new THREE.Vector3(0, h, 0).applyEuler(this.upright.rotation),
        ),
      );
    this.play(p);
    this.flap(
      this.body.plan.crown.across
        ? [-0.42 * p.armL, -0.42 * p.armR, 0] // its side points are its arms
        : crownOf(this.state, this.time, this.level, p.ball),
      dt,
      calm,
    );
    this.body.fur.update(dt, calm);
    this.express(p, look.eyes, look.mouth, dt);
    this.fx.group.position.set(
      this.group.position.x,
      this.group.position.y + this.face + 0.1 - 0.1 * this.sit,
      this.group.position.z,
    );
    this.fx.update(this.state, this.time, this.level, dt, camera);
  }

  private hang = 0;
  /** Off the ground: carried, falling, or in the middle of a leap. True when it may walk. */
  private flight(dt: number, calm: boolean) {
    const at = this.group.position;
    const vx = (at.x - this.last.x) / Math.max(dt, 1e-3),
      vz = (at.z - this.last.z) / Math.max(dt, 1e-3);
    this.last.copy(at);
    const c = Math.cos(this.heading),
      s = Math.sin(this.heading),
      pull = this.held ? 0.055 : 0;
    // the wind of the movement, in the body's own directions
    const wind = new THREE.Vector2(
      clamp((vx * c - vz * s) * pull, -0.7, 0.7),
      clamp((vx * s + vz * c) * pull, -0.7, 0.7),
    );
    this.swayV.x += (70 * (-wind.x - this.sway.x) - 9 * this.swayV.x) * dt;
    this.swayV.y += (70 * (-wind.y - this.sway.y) - 9 * this.swayV.y) * dt;
    if (!this.held) {
      this.sway.multiplyScalar(Math.exp(-7 * dt));
      this.swayV.multiplyScalar(Math.exp(-7 * dt));
    }
    this.sway.addScaledVector(this.swayV, calm ? 0 : dt);

    if (this.held) {
      this.goal = null;
      this.perch = null;
      this.leap = null;
      this.airV = 0;
      at.x = damp(at.x, this.held.x, 14, dt);
      at.z = damp(at.z, this.held.z, 14, dt);
      at.y = damp(at.y, this.held.y, 10, dt);
      this.walk = 0;
      return false;
    }
    if (this.leap) {
      const l = this.leap;
      l.t += dt / l.time;
      const k = Math.min(1, l.t);
      at.lerpVectors(l.from, l.to, ease(k));
      at.y =
        l.from.y + (l.to.y - l.from.y) * k + (0.22 / Math.sqrt(this.gravity)) * 4 * k * (1 - k);
      this.walk = 0;
      if (k < 1) return false;
      at.copy(l.to);
      this.leap = null;
      if (!l.sit) this.perch = null;
      this.poke(-0.9);
      l.done?.();
      return true;
    }
    if (!this.perch && at.y > 0) {
      this.airV -= 13 * this.gravity * dt;
      at.y += this.airV * dt;
      if (at.y <= 0) {
        at.y = 0;
        this.poke(clamp(this.airV * 0.35, -2.2, 0));
        this.onLand?.(-this.airV);
        this.airV = 0;
      }
      return false;
    }
    return true;
  }
  /** Jump onto something and sit there. */
  sitOn(x: number, y: number, z: number, radius: number, done?: () => void) {
    this.goal = null;
    this.onArrive = null;
    this.perch = { radius };
    this.leap = {
      from: this.group.position.clone(),
      to: new THREE.Vector3(x, y, z),
      t: 0,
      time: 0.5 / Math.sqrt(Math.max(0.4, this.gravity)),
      sit: true,
      done,
    };
  }
  /** The seat moved: go with it. */
  ride(x: number, y: number, z: number) {
    if (this.perch && !this.leap) this.group.position.set(x, y, z);
  }
  /** The seat is gone. */
  fall() {
    this.perch = null;
    this.airV = 0;
  }
  private hopOff(to: THREE.Vector3) {
    const at = this.group.position,
      d = to.clone().sub(at).setY(0);
    if (d.lengthSq() < 0.01) d.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    d.normalize().multiplyScalar((this.perch?.radius ?? 0.5) + this.radius * 0.75);
    this.leap = {
      from: at.clone(),
      to: new THREE.Vector3(at.x + d.x, 0, at.z + d.z),
      t: 0,
      time: 0.42 / Math.sqrt(Math.max(0.4, this.gravity)),
      sit: false,
    };
  }

  /** Walk to the goal, turning into the way; at rest, turn back to the viewer. */
  private steer(dt: number, camera: THREE.Camera) {
    const at = this.group.position;
    let face = Math.atan2(camera.position.x - at.x, camera.position.z - at.z);
    let going = 0;
    if (this.goal && this.perch) {
      this.hopOff(this.goal);
      return;
    }
    if (this.goal) {
      const dx = this.goal.x - at.x,
        dz = this.goal.z - at.z,
        far = Math.hypot(dx, dz);
      if (far < 0.06) {
        this.goal = null;
        const done = this.onArrive;
        this.onArrive = null;
        done?.();
      } else {
        going = clamp(far / 0.55, 0.28, 1);
        face = Math.atan2(dx, dz);
        const turned = Math.cos(wrap(face - this.heading)); // it slows down while it turns
        const pace = this.speed * going * clamp(0.25 + turned, 0.15, 1);
        const step = Math.min(far, pace * dt * this.walk);
        at.x += (dx / far) * step;
        at.z += (dz / far) * step;
        this.travel += step * Math.sign(dx || 1);
      }
    }
    this.walk = damp(this.walk, going > 0 ? 1 : 0, going > 0 ? 6 : 9, dt);
    if (this.walk < 0.002) this.walk = 0;
    this.stride += dt * 8.5 * this.walk * (0.6 + 0.4 * this.speed);
    const off = wrap(face - this.heading);
    this.heading += off * (1 - Math.exp(-6.5 * dt));
    this.bank = damp(this.bank, clamp(off, -1, 1) * 14 * this.walk, 6, dt);
    this.group.rotation.y = this.heading;
  }

  private watchAngles(watch: THREE.Vector3 | null) {
    if (!watch) return { x: 0, y: 0 };
    const at = this.group.position;
    const dx = watch.x - at.x,
      dz = watch.z - at.z,
      dy = watch.y - at.y - this.face;
    const yaw = wrap(Math.atan2(dx, dz) - this.heading);
    return {
      x: clamp(yaw / 0.9, -1, 1),
      y: clamp(Math.atan2(dy, Math.hypot(dx, dz)) / 0.5, -1, 1),
    };
  }

  /** The pose, with a round body: it rocks and waddles, and brings its arms out when it has something to say. */
  private play(p: Pose) {
    const w = this.walk,
      time = this.time,
      step = Math.sin(this.stride),
      { sit, state } = this,
      { plan } = this.body;
    this.model.position.y = 0.26 * p.hop - 0.05 * sit;
    this.squash(0.017 * p.squash + this.jelly - 0.02 * sit);
    this.put("lean", 0, 0.035 * w * Math.abs(step));
    this.turn(
      "lean",
      0.75 * p.pitch + 4 * w - 4 * sit,
      0.8 * p.roll + 7 * w * step + (state === "wave" ? 5 * Math.sin(time * 5) : 0),
      p.yaw + 7 * w * Math.cos(this.stride),
    );
    for (const [side, k] of [
      ["l", 1],
      ["r", -1],
    ] as const) {
      const lift = Math.max(0, k * Math.cos(this.stride)) * w,
        dangle = this.held ? 1 : 0;
      this.foot(
        side,
        0.07 * lift + 0.05 * Math.max(0, k * p.legs) - 0.05 * dangle,
        0.15 * w * k * step + 0.1 * sit,
        -16 * lift -
          55 * sit +
          30 * dangle +
          18 * k * p.legs +
          7 * sit * k * Math.sin(time * 2.4) -
          (k < 0 ? 50 * this.kick : 0),
      );
    }
    if (!plan.crown.across)
      for (const [side, k, arm, swing] of [
        ["l", -1, p.armL, p.swingL],
        ["r", 1, p.armR, p.swingR],
      ] as const) {
        const out = this.ease(`arm_${side}`, plan.arms || arm > 14 ? 1 : 0, 9);
        this.put(`shoulder_${side}`, 0, 0, out, out * (1 + 0.003 * Math.max(0, arm)));
        this.node(`shoulder_${side}`).rotation.set(
          rad(-0.55 * swing + 30 * w * k * step),
          0,
          rad(k * (42 + 0.78 * arm)),
        );
      }
  }

  /** The face. The eyes change shape through a line, like a blink; the mouth is a line until it opens. */
  private express(p: Pose, eyes: EyeShape, mouth: MouthShape, dt: number) {
    const shut = 0.1;
    if (eyes !== this.eyes) {
      this.eyeLid = Math.max(shut, this.eyeLid - dt * 13);
      if (this.eyeLid === shut) this.eyes = eyes;
    } else this.eyeLid = Math.min(1, this.eyeLid + dt * 8);
    if (mouth !== this.mouth) {
      this.lip = Math.max(shut, this.lip - dt * 14);
      if (this.lip === shut) this.mouth = mouth;
    } else this.lip = Math.min(1, this.lip + dt * 9);

    // nearly shut, an eye is a soft line: squashed any flatter it would look cross
    const lids = p.open * this.eyeLid,
      open = this.eyes === "open" && lids > 0.36 ? 1 : 0,
      arc =
        this.eyes === "happy"
          ? this.eyeLid
          : this.eyes === "closed"
            ? -this.eyeLid
            : open
              ? 0
              : -0.45,
      wide = 1 + 0.6 * (p.wide - 1);
    for (const [side, k] of [
      ["l", -1],
      ["r", 1],
    ] as const) {
      this.put(`eye_${side}`, 0.022 * p.gx, 0.016 * p.gz, wide * open, wide * lids * open);
      this.put(`arc_${side}`, 0, arc < 0 ? -0.03 : 0, arc ? 1 : 0, arc, arc ? 1 : 0);
      this.put(`brow_${side}`, 0, 0.035 * p.browY, p.brow, p.brow, p.brow);
      this.node(`brow_${side}`).rotation.z = -k * 0.42 * p.browTilt; // + worried: the outer ends drop
    }
    this.body.gaze.set(p.gx, p.gz);
    this.lipsNow = [
      damp(this.lipsNow[0], 1 - 0.12 * p.amp, 30, dt),
      damp(this.lipsNow[1], 0.22 + 1.05 * p.amp, 30, dt),
    ];
    const talk =
      this.mouth === "talk"
        ? [this.lipsNow[0], this.lipsNow[1] * this.lip]
        : this.mouth === "o"
          ? [0.62, 0.95 * this.lip]
          : [0, 0];
    this.put("mouth", 0, 0, talk[0], talk[1], talk[0] ? 1 : 0);
    const line = { smile: p.smile, frown: -0.8 * p.smile, zip: 0.12, talk: 0, o: 0 }[this.mouth];
    this.put("smile", 0, 0, line ? 0.7 + 0.3 * p.smile : 0, line * this.lip, line ? 1 : 0);
  }
}

function wrap(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
