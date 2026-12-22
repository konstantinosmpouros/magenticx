/**
 * One living character: a glTF model with named joints, played by the shared poses.
 * No React in here: the mobile app can use the same file.
 */
import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";

import { Effects, type EffectColors } from "./effects";
import { Fur } from "./fur";
import {
  BODY_COLORS,
  FUR_ROOTS,
  gazeOf,
  paint,
  SECOND_COLORS,
  tint,
  type OrbArt,
} from "./materials";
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
import { Trail, type TrailUniforms } from "./trail";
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

export type CharacterId = "nubo" | "umbro" | "petro" | "lumo";
export const CHARACTERS: readonly CharacterId[] = ["nubo", "umbro", "petro", "lumo"];

/** What sets the characters apart: measures, and how each body plays a pose. */
type Body = {
  /** Where the bubble hangs, the effects' centre, their reach, and the room it needs around itself. */
  top: number;
  face: number;
  reach: number;
  radius: number;
  /** Which part is the face, which joint carries it, and how a hat of width 1 sits on top. */
  skin: string;
  head: string;
  hat: { size: number; sink: number; crown?: number } | null; // crown: the top of the head above its joint, when the shape can't tell
  /** Glass eyes with real eyelids, and no mouth until it speaks. Its fur: where the ears are hinged. */
  furry?: { ears: { x: number; y: number; top: number } };
  play: (a: Avatar, p: Pose, time: number) => void;
};

const BODIES: Record<CharacterId, Body> = {
  nubo: {
    top: 1.6,
    face: 1,
    reach: 1,
    radius: 0.74,
    skin: "body",
    head: "lean",
    hat: { size: 0.92, sink: 0.02, crown: 1.164 },
    furry: { ears: { x: 0.27, y: 1.2, top: 1.4 } },
    play(a, p, time) {
      const w = a.walk,
        step = Math.sin(a.stride),
        { sit } = a,
        s = a.state;
      a.model.position.y = 0.26 * p.hop - 0.05 * sit;
      a.squash(0.017 * p.squash + a.jelly - 0.02 * sit);
      a.put("lean", 0, -0.055 + 0.035 * w * Math.abs(step));
      a.turn(
        "lean",
        0.75 * p.pitch + 4 * w - 4 * sit,
        0.8 * p.roll + 7 * w * step + (s === "wave" ? 5 * Math.sin(time * 5) : 0),
        p.yaw + 7 * w * Math.cos(a.stride),
      );
      for (const [side, k] of [
        ["l", 1],
        ["r", -1],
      ] as const) {
        const lift = Math.max(0, k * Math.cos(a.stride)) * w,
          dangle = a.held ? 1 : 0;
        a.foot(
          side,
          0.07 * lift + 0.05 * Math.max(0, k * p.legs) - 0.07 * dangle,
          0.15 * w * k * step + 0.1 * sit,
          -16 * lift -
            55 * sit +
            30 * dangle +
            18 * k * p.legs +
            7 * sit * k * Math.sin(time * 2.4) -
            (k < 0 ? 50 * a.kick : 0),
        );
      }
      a.put("orb", 0, 0, 1 + 0.14 * p.pulse);
      a.node("orb").rotation.z = s === "thinking" ? -time * 1.4 : 0.12 * Math.sin(time * 0.8);
      // the ears say the rest
      const beat = Math.sin(time * 5.5),
        flick = Math.max(0, Math.sin(time * 1.57 + 1)) ** 40 * Math.sin(time * 30);
      const say: Partial<Record<AvatarState, [l: number, r: number, forward: number]>> = {
        listening: [-13, -13, 14 + 12 * a.loud],
        thinking: [-9, 27 + 4 * beat, 4],
        speaking: [4 - 16 * a.loud, 4 - 16 * a.loud, 5],
        happy: [-10 + 7 * beat, -10 - 7 * beat, 4],
        surprised: [-17, -17, -10],
        sleeping: [44, 44, 10],
        waking: [40 - 54 * p.ball, 40 - 54 * p.ball, 0],
        muted: [22, 22, 6],
        sad: [58, 58, 16],
        wave: [-4, 14 + 26 * Math.sin(time * 10), 0],
        dance: [16 * beat, -16 * beat, 0],
        carried: [20, 20, -8],
      };
      const [l, r, f] = say[s] ?? [0, 20 * flick, 0];
      a.ears(l, r, f);
    },
  },
  umbro: {
    top: 1.68,
    face: 1.12,
    reach: 0.98,
    radius: 0.62,
    skin: "dark",
    head: "lean",
    hat: null,
    play(a, p, time) {
      // it glides: no steps, the cloak does the walking
      const w = a.walk,
        s = a.state,
        rest = a.ease("rest", s === "sleeping" ? 1 : 0, 3),
        up = a.ease("up", s === "thinking" ? 1 : 0, 4);
      a.squash(0.012 * p.squash + a.jelly);
      a.put(
        "lean",
        0,
        0.035 + 0.02 * Math.sin(time * 1.4) * (1 - rest) + 0.2 * p.hop - 0.07 * rest - 0.05 * a.sit,
      );
      a.turn("lean", 0.55 * p.pitch + 7 * w, 0.75 * p.roll + 0.8 * a.bank, p.yaw);
      a.turn("gaze", -13 * p.gz + 5 * rest, 0, 15 * p.gx);
      // the orb hangs between its hands; when it thinks, the orb rises and turns
      a.put(
        "orb",
        0,
        0.018 * Math.sin(time * 1.9) + 0.05 * p.ball + 0.13 * up - 0.03 * rest,
        1 + 0.2 * p.pulse - 0.08 * rest,
      );
      a.node("orb").rotation.z = up * -time * 1.6;
      for (const [side, k, arm, swing] of [
        ["l", -1, p.armL, p.swingL],
        ["r", 1, p.armR, p.swingR],
      ] as const) {
        const open = clamp(arm / 130, -0.1, 1),
          wave = s === "wave" && k > 0 ? 1 : 0;
        a.node(`shoulder_${side}`).rotation.set(
          rad(-62 * open * (0.55 + 0.45 * wave) - 9 * up + 6 * rest),
          rad(k * (40 * open + 0.12 * swing)),
          rad(k * (30 * open + (wave ? 14 * Math.sin(time * 9) : 0))),
          "YXZ",
        );
      }
      a.light(0.42 + 0.9 * p.pulse + 0.35 * up - 0.25 * rest);
    },
  },
  petro: {
    top: 1.66,
    face: 1.12,
    reach: 1,
    radius: 0.72,
    skin: "visor",
    head: "lean",
    hat: { size: 1.02, sink: 0.05, crown: 0.516 },
    play(a, p, time) {
      const s = a.state,
        w = a.walk,
        low = a.ease("low", s === "sleeping" ? 1 : 0, 2.5),
        air = a.held ? 1 : 0;
      const bob = 0.035 * Math.sin(time * 1.6) * (1 - 0.6 * low);
      a.put(
        "lean",
        0,
        bob + 0.24 * p.hop - 0.17 * low - 0.13 * a.sit,
        1 - (0.012 * p.squash + a.jelly) / 2,
        1 + 0.012 * p.squash + a.jelly,
      );
      a.turn("lean", 0.85 * p.pitch + 13 * w, 0.9 * p.roll + a.bank, p.yaw);
      a.turn("gaze", -9 * p.gz, 0, 12 * p.gx);
      // two loose fins: they lag, steer and gesture without touching the body
      const drift = 5 * Math.sin(time * 1.6 + 0.8);
      a.node("shoulder_r").rotation.set(
        rad(26 * w - 0.35 * p.swingR),
        0,
        rad(0.95 * p.armR + drift + 14 * p.hop),
      );
      a.node("shoulder_l").rotation.set(
        rad(26 * w - 0.35 * p.swingL),
        0,
        rad(-0.95 * p.armL - drift - 14 * p.hop),
      );
      a.put("orb", 0, 0, 1 + 0.2 * p.pulse);
      a.node("orb").rotation.z = s === "thinking" ? -time * 1.6 : 0;
      a.put(
        "hover",
        0,
        0.01 * Math.sin(time * 1.6) - 0.12 * low - 0.1 * a.sit,
        (1 + 0.1 * Math.sin(time * 3.2) + 0.45 * p.hop) * (1 - 0.35 * low) * (1 - 0.7 * air),
      );
      const [l, r] =
        s === "listening"
          ? [-16, -16]
          : s === "thinking"
            ? [-6, 24]
            : s === "sad" || s === "sleeping"
              ? [38, 38]
              : s === "muted"
                ? [18, 18]
                : s === "happy"
                  ? [-12, -12]
                  : s === "surprised"
                    ? [-20, -20]
                    : [0, 0];
      a.ears(l, r, 0);
    },
  },
  lumo: {
    top: 1.74,
    face: 1.07,
    reach: 1.06,
    radius: 0.78,
    skin: "visor",
    head: "neck",
    hat: { size: 1.2, sink: 0.05, crown: 0.502 },
    play(a, p, time) {
      const w = a.walk,
        s = a.state,
        trot = Math.sin(a.stride),
        down = Math.max(a.ease("down", s === "sleeping" ? 1 : 0, 3), a.sit),
        up = 1 - down;
      const paw = a.ease("paw", s === "wave" ? 1 : 0, 9),
        dangle = a.ease("dangle", a.held ? 1 : 0, 8);
      a.model.position.y = 0.24 * p.hop;
      a.squash(0.012 * p.squash + a.jelly);
      a.put("lean", 0, 0.018 * w * Math.abs(Math.cos(a.stride)) - 0.27 * down);
      a.turn(
        "lean",
        -3 * paw + (s === "happy" || s === "dance" ? 2 * Math.sin(time * 8) : 0),
        0.3 * p.roll + 2.5 * w * trot + 5 * paw,
        0.35 * p.yaw,
      );
      a.turn(
        "neck",
        0.9 * p.pitch - 3 * w + 6 * down * (s === "sleeping" ? 1 : 0),
        0.95 * p.roll - 2 * w * trot,
        0.75 * p.yaw,
      );
      a.turn("gaze", -8 * p.gz, 0, 10 * p.gx);
      // it trots, a front leg with the opposite back one; it lies down with its paws ahead
      for (const [leg, k, front] of [
        ["fl", 1, 1],
        ["fr", -1, 1],
        ["bl", -1, 0],
        ["br", 1, 0],
      ] as const) {
        const step = 27 * w * k * trot,
          kick = 16 * p.legs * k,
          lazy = 5 * Math.sin(time * 2.4 + k) * a.sit;
        const hi = leg === "fr" ? paw * (-78 + 16 * Math.sin(time * 10)) - 45 * a.kick : 0;
        a.turn(
          `hip_${leg}`,
          up * (step + kick) + down * (front ? -82 : 80) + lazy + hi + dangle * (front ? -18 : 22),
          0,
          0,
        );
      }
      // the tail is its mood: it wags, it droops, the lantern swings after it
      const merry = a.ease(
          "merry",
          s === "happy" || s === "dance" || s === "wave"
            ? 1
            : s === "speaking" || s === "listening"
              ? 0.45
              : 0.12,
          4,
        ),
        blue = a.ease("blue", s === "sad" ? 1 : s === "sleeping" ? 0.6 : 0, 3);
      const back = a.ease("back", a.hatted ? 1 : 0, 5),
        wag = Math.sin(time * (3 + 6 * merry));
      a.turn("tail", -20 * back - 24 * blue - 5 * w, 13 * merry * wag, 10 * merry * wag);
      a.turn(
        "lamp",
        20 * back + 20 * blue + 5 * w + 6 * Math.sin(time * 1.7),
        -(13 * merry * wag) + 9 * merry * Math.cos(time * (3 + 6 * merry)),
        0,
      );
      a.put("orb", 0, 0, 1 + 0.18 * p.pulse);
      const [l, r] =
        s === "listening" ? [-14, -14] : s === "sad" || s === "sleeping" ? [16, 16] : [0, 0];
      a.ears(l, r, s === "thinking" ? -14 : 0);
    },
  },
};

const tilt = new THREE.Quaternion(),
  AHEAD = new THREE.Vector3(0, 0, 1);
const loader = new GLTFLoader();
const feel = new THREE.Raycaster();

export class Avatar {
  readonly group = new THREE.Group(); // where it stands and which way it faces
  readonly fx: Effects;
  state: AvatarState = "idle";
  model!: THREE.Object3D;
  walk = 0;
  stride = 0;
  travel = 0;
  bank = 0;
  jelly = 0;
  /** 0..1: sitting down, and the leg of a kick. */
  sit = 0;
  kick = 0;
  clock = 0;
  /** How many layers of fur: set before loading, fewer on a phone. */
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
  private nodes = new Map<string, THREE.Object3D>();
  private rest = new Map<
    THREE.Object3D,
    { p: THREE.Vector3; s: THREE.Vector3; q: THREE.Quaternion }
  >();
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
  private fur: Fur | null = null;
  private cloth: Trail | null = null;
  private eased = new Map<string, number>();
  private dt = 0;
  private lids: { up: THREE.Object3D; low: THREE.Object3D }[] = [];
  private lid: [number, number] = [0, 0];
  private ear = { l: 0, r: 0, f: 0, vl: 0, vr: 0 };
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
    this.body = BODIES[id];
    this.fx = new Effects(this.body.reach, colors);
  }

  get loud() {
    return this.level;
  }
  get top() {
    return this.body.top;
  }
  get radius() {
    return this.body.radius;
  }
  get sitting() {
    return this.perch !== null;
  }
  get busy() {
    return this.leap !== null;
  }
  get airborne() {
    return this.held !== null || (!this.perch && !this.leap && this.group.position.y > 0.02);
  }

  async load(url: string, art: OrbArt) {
    const gltf = await loader.loadAsync(url);
    this.model = gltf.scene;
    const skins = new Map<string, THREE.Material>();
    this.model.traverse((o) => {
      this.nodes.set(o.name, o);
      this.rest.set(o, { p: o.position.clone(), s: o.scale.clone(), q: o.quaternion.clone() });
      if (!(o instanceof THREE.Mesh)) return;
      const name = (o.material as THREE.Material).name;
      if (!skins.has(name)) skins.set(name, paint(name, art));
      o.material = skins.get(name)!;
      o.castShadow = !/eye|mouth|hover/.test(o.name);
      o.receiveShadow = true;
    });
    this.model.updateMatrixWorld(true);
    this.model.traverse((o) => {
      if (!(o instanceof THREE.Mesh)) return;
      const m = o.material as THREE.Material,
        sway = m.userData.sway as TrailUniforms | null | undefined;
      // two parts may share a paint but not a place: each keeps its own
      if (m.userData.u) {
        const own = paint(m.name, art);
        own.userData.u.uAt.value.setFromMatrixPosition(o.matrixWorld);
        o.material = own;
        if (sway && o.name === "body")
          this.cloth = new Trail(o, 0.4, own.userData.sway as TrailUniforms);
      }
    });
    this.upright.add(this.model);
    this.group.add(this.upright);
    this.model.updateMatrixWorld(true);
    if (this.body.furry) this.furnish(this.body.furry.ears);
    return this;
  }

  /** Where the eyes' joint sits in the head's space: some faces turn as a whole. */
  private eyesFrom() {
    const j = this.nodes.get("gaze");
    return j ? this.rest.get(j)!.p : new THREE.Vector3();
  }
  /** A number that a body keeps for itself and moves gently: curling up, putting something down. */
  ease(key: string, to: number, rate = 5) {
    const v = damp(this.eased.get(key) ?? to, to, rate, this.dt);
    this.eased.set(key, v);
    return v;
  }

  /** Fur, and eyelids that fit the glass. */
  private furnish(ears: { x: number; y: number; top: number }) {
    const lean = this.node("lean").position.y,
      eye = this.rest.get(this.node("eye_l"))!,
      lid = paint("Lid") as THREE.MeshStandardMaterial;
    lid.bumpMap = Fur.streaks();
    lid.bumpScale = 1.2;
    const lash = new THREE.MeshStandardMaterial({ color: "#10131d", roughness: 0.6 });
    const low = (v: THREE.Vector3) => v.clone();
    this.fur = new Fur(
      this.node("body") as THREE.Mesh,
      [
        ...["eye_l", "eye_r"].map((n) => ({
          at: low(this.node(n).position),
          radius: eye.s.y * 1.04,
          soft: 0.17,
          dark: true,
        })),
        { at: low(this.node("orb").position), radius: 0.115, soft: 0.13 },
        { at: low(this.node("mouth_talk").position), radius: 0.05, soft: 0.2 },
      ],
      { x: ears.x, y: ears.y - lean, top: ears.top - lean },
      Avatar.layers,
      0.6,
    );
    const dome = new THREE.SphereGeometry(1.075, 36, 14, 0, Math.PI * 2, 0, Math.PI / 2),
      edge = new THREE.TorusGeometry(1.06, 0.045, 10, 48).rotateX(Math.PI / 2);
    for (const side of ["l", "r"]) {
      const make = (flip: number) => {
        const g = new THREE.Group();
        g.add(new THREE.Mesh(dome, lid), new THREE.Mesh(edge, lash));
        g.scale.set(1, flip, 1).multiplyScalar(flip < 0 ? 0.965 : 1);
        /* the upper lid closes over the lower */ const hold = new THREE.Group();
        hold.add(g);
        this.node(`eye_${side}`).add(hold);
        return hold;
      };
      this.lids.push({ up: make(1), low: make(-1) });
    }
  }
  get hatted() {
    return this.hatOn !== null;
  }
  /** How brightly the orb it carries shines on its clothes. */
  light(k: number) {
    this.model.traverse((o) => {
      const u = ((o as THREE.Mesh).material as THREE.Material | undefined)?.userData.u;
      if (u) u.uLit.value = k;
    });
  }
  /** How far each ear drops to its side and both tip forward, in degrees. They follow on springs and flap when the body jolts. */
  ears(l: number, r: number, f: number) {
    this.earGoal = [l, r, f];
  }
  private earGoal: [number, number, number] = [0, 0, 0];
  private flap(dt: number, calm: boolean) {
    const e = this.ear,
      [l, r, f] = this.earGoal,
      jolt = calm ? 0 : -150 * this.jelly - 9 * (this.speedOf.hop ?? 0),
      hat = this.fur && this.hatOn ? 34 : 0;
    const h = Math.min(dt, 0.033);
    e.vl = (e.vl + 260 * (l + jolt + hat - e.l) * h) * Math.exp(-15 * h);
    e.l = clamp(e.l + e.vl * h, -24, 78);
    e.vr = (e.vr + 260 * (r + jolt + hat - e.r) * h) * Math.exp(-15 * h);
    e.r = clamp(e.r + e.vr * h, -24, 78);
    e.f = damp(e.f, f, 9, dt);
    if (this.fur) {
      this.fur.ears(rad(e.l), rad(e.f), rad(e.r), rad(e.f));
      return;
    }
    this.node("ear_l").rotation.set(rad(e.f), 0, rad(e.l));
    this.node("ear_r").rotation.set(rad(e.f), 0, rad(-e.r));
  }
  /** A foot: up, forwards, and how far the toes point down. */
  foot(side: "l" | "r", up: number, on: number, toes: number) {
    this.put(`foot_${side}`, 0, up);
    const o = this.node(`foot_${side}`);
    o.position.z = this.rest.get(o)!.p.z + on;
    o.rotation.x = rad(toes);
  }

  /** The point of the face's surface in front of (x, y), in the head joint's space. */
  private surface(x: number, y: number, off: number) {
    const head = this.node(this.body.head),
      from = head.localToWorld(new THREE.Vector3(x, y, 4)),
      dir = new THREE.Vector3(0, 0, -1).transformDirection(head.matrixWorld);
    feel.set(from, dir);
    const hit = feel.intersectObject(this.node(this.body.skin), false)[0];
    return hit
      ? head.worldToLocal(hit.point.clone()).add(new THREE.Vector3(0, 0, off))
      : new THREE.Vector3(x, y, this.node("eye_l").position.z);
  }

  /** Its hat, glasses and colour. */
  wear(look: Look) {
    const head = this.node(this.body.head),
      { size, sink, crown } = this.body.hat ?? { size: 1, sink: 0 };
    this.hatOn?.removeFromParent();
    this.glassesOn?.removeFromParent();
    this.hatOn = this.body.hat ? buildHat(look.hat) : null;
    this.glassesOn = null;
    if (this.hatOn) {
      const box = new THREE.Box3(),
        shell = this.node("body") as THREE.Mesh;
      shell.geometry.computeBoundingBox();
      box.copy(shell.geometry.boundingBox!);
      this.hatOn.position.set(0, (crown ?? box.max.y + shell.position.y) - sink * size, 0);
      this.hatOn.scale.setScalar(size);
      head.add(this.hatOn);
    }
    const eye = this.rest.get(this.node("eye_l"))!,
      from = this.eyesFrom();
    this.glassesOn = buildGlasses(look.glasses, Math.abs(eye.p.x), eye.s.y * (this.fur ? 1 : 1.6));
    if (this.glassesOn) {
      const y = eye.p.y + from.y,
        front = this.surface(0, y, 0).z;
      this.glassesOn.position.set(0, y, Math.max(front, eye.p.z + from.z) + eye.s.y * 0.28);
      head.add(this.glassesOn);
    }
    if (this.id in SECOND_COLORS) {
      const id = this.id as keyof typeof SECOND_COLORS,
        at = BODY_COLORS[id][look.color] ? look.color : 0;
      this.model.traverse((o) => {
        if (o instanceof THREE.Mesh)
          tint(o.material as THREE.Material, BODY_COLORS[id][at], SECOND_COLORS[id][at]);
      });
    }
    if (this.id === "nubo") {
      const at = BODY_COLORS.nubo[look.color] ? look.color : 0,
        tip = BODY_COLORS.nubo[at],
        root = FUR_ROOTS[at];
      this.fur!.color(root, tip);
      const lid = new THREE.Color(root).lerp(new THREE.Color(tip), 0.3),
        sole = new THREE.Color(root).multiplyScalar(0.85);
      this.model.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.MeshStandardMaterial | undefined;
        if (m?.name === "Lid") m.color.copy(lid);
        if (m?.name === "Foot") m.color.copy(sole);
      });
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
    const n = this.nodes.get(name);
    if (!n) throw new Error(`${this.id} has no joint "${name}"`);
    return n;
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
    this.body.play(this, p, this.time);
    this.cloth?.update(dt, calm);
    if (!this.fur && this.nodes.has("ear_l")) this.flap(dt, calm);
    if (this.fur) {
      this.flap(dt, calm);
      this.fur.update(dt, calm);
      this.glance(p, look.eyes, look.mouth, dt);
    } else this.face(p, look.eyes, look.mouth, dt);
    this.fx.group.position.set(
      this.group.position.x,
      this.group.position.y + this.body.face - 0.17 * this.sit,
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
      dy = watch.y - at.y - this.body.face;
    const yaw = wrap(Math.atan2(dx, dz) - this.heading);
    return {
      x: clamp(yaw / 0.9, -1, 1),
      y: clamp(Math.atan2(dy, Math.hypot(dx, dz)) / 0.5, -1, 1),
    };
  }

  /** The furry face: the eyes turn and the lids do the rest. The upper one gets heavy or shuts, the lower one rises in a smile. */
  private glance(p: Pose, eyes: EyeShape, mouth: MouthShape, dt: number) {
    const mood: [number, number] =
      eyes === "closed"
        ? [1, 0.45]
        : eyes === "happy"
          ? [0.16, 1]
          : [clamp(1 - p.open, 0, 1), 0.28 * clamp(p.smile - 1, 0, 1)];
    this.lid = [damp(this.lid[0], mood[0], 34, dt), damp(this.lid[1], mood[1], 16, dt)];
    const [shut, smile] = this.lid,
      slope = 0.24 + 0.2 * p.brow * p.browTilt; // the glass sits turned outwards: level it, or half shut looks cross
    this.lids.forEach(({ up, low }, i) => {
      up.rotation.set(rad(-76 + 104 * shut), 0, (i ? -1 : 1) * slope); // + worried: the outer ends drop
      low.rotation.set(rad(80 - 66 * smile), 0, 0);
    });
    for (const side of ["l", "r"]) {
      const w = 1 + 0.5 * (p.wide - 1);
      this.put(`eye_${side}`, 0, 0, w, w * (1 - 0.12 * shut), w * (1 - 0.3 * shut));
    }
    gazeOf((this.node("eye_l") as THREE.Mesh).material as THREE.Material).set(p.gx, p.gz);
    const said =
      mouth === "talk"
        ? [1 - 0.15 * p.amp, 0.15 + 1.35 * p.amp]
        : mouth === "o"
          ? [0.7, 0.95]
          : [0, 0];
    this.lipsNow = [damp(this.lipsNow[0], said[0], 26, dt), damp(this.lipsNow[1], said[1], 26, dt)];
    this.put("mouth_talk", 0, 0, this.lipsNow[0], this.lipsNow[1], 1);
  }

  /** The face behind a visor: the eyes change shape through a line, like a blink; the mouth is there only while it speaks. */
  private face(p: Pose, eyes: EyeShape, mouth: MouthShape, dt: number) {
    const shut = 0.1;
    if (eyes !== this.eyes) {
      this.eyeLid = Math.max(shut, this.eyeLid - dt * 13);
      if (this.eyeLid === shut) this.eyes = eyes;
    } else this.eyeLid = Math.min(1, this.eyeLid + dt * 8);
    if (mouth !== this.mouth) {
      this.lip = Math.max(shut, this.lip - dt * 14);
      if (this.lip === shut) this.mouth = mouth;
    } else this.lip = Math.min(1, this.lip + dt * 9);

    const open = this.eyes === "open" ? 1 : 0;
    const arc =
      this.eyes === "happy" ? this.eyeLid : this.eyes === "closed" ? -0.62 * this.eyeLid : 0;
    for (const side of ["l", "r"]) {
      this.put(`eye_${side}`, 0, 0, p.wide * open, p.wide * p.open * this.eyeLid * open);
      this.put(`eye_happy_${side}`, 0, 0, arc ? 1 : 0, arc, arc ? 1 : 0);
      // no room for brows on a visor: the eyes slant instead
      const eye = this.node(`eye_${side}`),
        s = side === "l" ? -1 : 1;
      eye.quaternion
        .copy(this.rest.get(eye)!.q)
        .multiply(tilt.setFromAxisAngle(AHEAD, -s * 0.32 * p.brow * p.browTilt));
    }
    this.lipsNow = [
      damp(this.lipsNow[0], 1 - 0.18 * p.amp, 30, dt),
      damp(this.lipsNow[1], 0.3 + 1.5 * p.amp, 30, dt),
    ];
    const talk =
      this.mouth === "talk"
        ? [this.lipsNow[0], this.lipsNow[1] * this.lip]
        : this.mouth === "o"
          ? [0.72, 1.55 * this.lip]
          : [0, 0];
    // under a hood there is no mouth: the eyes and the orb do the talking
    if (this.nodes.has("mouth_talk"))
      this.put("mouth_talk", 0, 0, talk[0], talk[1], talk[0] ? 1 : 0);
  }
}

function wrap(a: number) {
  return Math.atan2(Math.sin(a), Math.cos(a));
}
