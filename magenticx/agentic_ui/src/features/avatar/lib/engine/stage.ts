/**
 * The avatar's world on the screen: the renderer, the camera, the hands of the user (tap, drag, throw)
 * and what the character does when nobody asks. The page tells it a state ("listening", "speaking"…)
 * and what is being said; it does the rest.
 */
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

import { Avatar } from "./avatar";
import type { EffectColors } from "./effects";
import { itemDef, type ItemKind } from "./items";
import { CHARACTERS, SHAPES, type CharacterId } from "./fluffs";
import { clamp, EMOTE_SECONDS, type AvatarState, type Emote, type Tone } from "./poses";
import { skinOf } from "./shapes";
import { Sounds } from "./sounds";
import { FLOOR, groundOf, SPACE_IDS, SPACES, type Placed, type SpaceId, type Time } from "./spaces";
import { PLAIN, type Look } from "./wardrobe";
import { World, type Item, type RoomColors } from "./world";

const damp = THREE.MathUtils.damp;
const NAP_AFTER = 60; // seconds alone before it falls asleep
const WAKE_LEVEL = 0.2; // how loud a voice wakes it
/** Under about 40 frames a second it draws fewer pixels, down to this many per CSS pixel. */
const SLOW_FRAME = 1 / 40;
const LEAST_SHARP = 0.8;
/** The character hangs with its middle under the pointer. */
const WAIST = 0.85;
const UP = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);

export type StageOptions = {
  calm: boolean;
  colors: { room: RoomColors; effects: EffectColors };
  onLayout?: (space: SpaceId, layout: Placed[]) => void;
  onSelect?: (item: { kind: ItemKind } | null) => void;
  onSky?: (top: string, low: string) => void;
};

type Press = {
  x: number;
  y: number;
  id: number;
  moved: boolean;
  yaw: number;
  pitch: number;
  what: Item | "avatar" | null;
  off: THREE.Vector3;
  at: THREE.Vector3;
  v: THREE.Vector3;
};

export class Stage {
  readonly world = new World();
  readonly sounds = new Sounds();
  avatar: Avatar | null = null;
  /** Pixels of the canvas under the page's composer: the scene centres in what is left. */
  cover = 0;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 60);
  private timer = new THREE.Timer();
  private cast = new Map<CharacterId, Promise<Avatar>>();
  private gone = false;
  private heading: SpaceId | null = null;
  private furnished = new Map<SpaceId, Promise<void>>();
  private wanted: CharacterId = CHARACTERS[0];
  private looks: Partial<Record<CharacterId, Look>> = {};

  private asked: AvatarState = "idle"; // the page's state
  /** Nothing it has to say or work out: it may play. */
  private get free() {
    return this.asked === "idle" || this.asked === "listening";
  }
  private act: { state: AvatarState; until: number } | null = null; // its own, only while idle
  private level = 0;
  private pretend = false;
  private chasing: { ball: Item; kicks: number; last: number } | null = null;
  private seat: Item | null = null;
  private next = 3;
  private alone = 0;
  private asleep = false;
  private grow = 0;
  private pokes = 0;
  private gazeAt: { item: Item; until: number } | null = null;

  private editing = false;
  private selected: Item | null = null;
  private halo: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;

  private pointer = new THREE.Vector2();
  private hovering = false;
  private watch = new THREE.Vector3();
  private orbit = { yaw: 0, pitch: 0.2, zoom: 1, wantYaw: 0, wantPitch: 0.2, wantZoom: 1 };
  private focus = new THREE.Vector3(0, 1.2, 0);
  private near = 1.25; // it starts a little further and comes in
  private press: Press | null = null;
  private ray = new THREE.Raycaster();
  private marker: THREE.Mesh<THREE.RingGeometry, THREE.MeshBasicMaterial>;
  private stop: (() => void)[] = [];
  private size = { w: 1, h: 1, cover: 0 };
  private skyText = "";
  private now = 0;

  constructor(
    private canvas: HTMLCanvasElement,
    private options: StageOptions,
  ) {
    const r = (this.renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    }));
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.toneMapping = THREE.NeutralToneMapping; // the Blender renders use the same transform
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    this.scene.environment = reflections(r);
    const rim = new THREE.DirectionalLight(0xe6dcff, 0.9);
    rim.position.set(3, 4, -5);
    this.scene.add(rim, this.world.group);

    const flatRing = (a: number, b: number) => {
      const m = new THREE.Mesh(
        new THREE.RingGeometry(a, b, 56),
        new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
      );
      m.rotation.x = -Math.PI / 2;
      m.position.y = 0.035;
      this.scene.add(m);
      return m;
    };
    this.marker = flatRing(0.16, 0.2);
    this.halo = flatRing(0.93, 1);

    this.world.onChange = () => options.onLayout?.(this.world.id, this.world.layout());
    this.recolor(options.colors);
    this.listen();
    let id = 0;
    const loop = () => {
      id = requestAnimationFrame(loop);
      this.frame();
    };
    id = requestAnimationFrame(loop);
    this.stop.push(() => cancelAnimationFrame(id));
  }

  /** A character ready to be drawn, made once. */
  private bring(id: CharacterId): Promise<Avatar> {
    const known = this.cast.get(id);
    if (known) return known;
    Avatar.layers = window.matchMedia("(pointer: coarse)").matches ? 20 : 32;
    const a = new Avatar(id, this.options.colors.effects);
    a.wear(this.looks[id] ?? PLAIN);
    const coming = this.prepare(a.group).then(() => a);
    this.cast.set(id, coming);
    return coming;
  }
  /**
   * The graphics card builds the materials of something before it is shown;
   * left to its first frame, the whole page would stand still meanwhile.
   * (three's own compileAsync cannot be called off when the stage goes.)
   */
  private async prepare(o: THREE.Object3D) {
    if (this.gone) return;
    this.renderer.compile(o, this.camera, this.scene);
    // `isReady` is three's own, only missing from its types
    const made = [...(this.renderer.info.programs ?? [])] as unknown as { isReady(): boolean }[];
    while (!this.gone && !made.every((program) => program.isReady()))
      await new Promise((next) => window.setTimeout(next, 16));
  }
  /** The materials of a space and of what comes in it, built once from samples that are never drawn. */
  private furnish(id: SpaceId): Promise<void> {
    const known = this.furnished.get(id);
    if (known) return known;
    const kinds = new Set(SPACES[id].layout.map(({ kind }) => kind));
    const parts = [
      () => groundOf(id).root,
      ...[...kinds].map((kind) => () => itemDef(kind).make().root),
    ];
    // one thing at a time: a whole space at once holds up a slow phone for a second
    const ready = (async () => {
      for (const part of parts) {
        await this.breath(id);
        if (this.gone) return;
        await this.prepare(part());
      }
    })();
    this.furnished.set(id, ready);
    return ready;
  }
  /** Lets the page go on: until it has nothing else to do, or only for a moment when someone waits for this space. */
  private breath(space?: SpaceId) {
    return new Promise<void>((next) => {
      if (space && space === this.heading) window.setTimeout(next, 0);
      else if (window.requestIdleCallback)
        window.requestIdleCallback(() => next(), { timeout: 2000 });
      else window.setTimeout(next, 100);
    });
  }
  /** The other shapes and spaces, one by one while nothing else goes on: choosing one is then immediate. */
  private async warm() {
    const jobs = [
      ...SHAPES.map((id) => async () => void skinOf(id)),
      ...SPACE_IDS.map((id) => () => this.furnish(id)),
    ];
    for (const job of jobs) {
      await this.breath();
      if (this.gone) return;
      await job().catch(() => undefined);
    }
  }

  // -- the page's controls: the character
  async character(id: CharacterId) {
    this.wanted = id;
    const next = await this.bring(id);
    if (this.gone || this.wanted !== id || this.avatar === next) return;
    const old = this.avatar;
    if (!old) void this.warm();
    if (old) {
      old.held = null;
      next.group.position.set(old.group.position.x, 0, old.group.position.z);
      if (this.seat) this.seat = null;
      this.world.burst(old.group.position, {
        colors: ["#ffffff", "#d9ccff", "#bfeaff"],
        count: 8,
        y: 0.9,
        force: 1.2,
      });
      old.fall();
      this.scene.remove(old.group, old.fx.group);
    }
    this.scene.add(next.group, next.fx.group);
    this.avatar = next;
    this.grow = 0;
    next.goal = null;
    next.onLand = (speed) => {
      this.sounds.play("land");
      this.world.burst(next.group.position, {
        colors: ["#ffffff"],
        count: Math.min(10, Math.round(speed * 1.4)),
        y: 0.05,
        force: 0.8,
      });
    };
    this.sounds.play("pop");
    if (this.free) this.emote("wave");
  }
  wear(id: CharacterId, look: Look) {
    this.looks[id] = look;
    void this.cast.get(id)?.then((a) => a.wear(look));
  }
  /** How the sentence it is saying is meant: its hands follow. */
  setTone(tone: Tone) {
    if (this.avatar) this.avatar.tone = tone;
  }
  setState(state: AvatarState) {
    this.asked = state;
    this.alone = 0;
    if (state === "idle") {
      this.next = 3;
      return;
    }
    this.act = null;
    this.asleep = false;
    this.chasing = null;
    // for a conversation it comes to the front and faces you, unless it sits comfortably
    if (
      this.avatar &&
      !this.options.calm &&
      !this.seat &&
      ["listening", "speaking", "waking"].includes(state)
    )
      this.comeHere();
  }
  /** 0..1, the voice it hears or speaks with; `null` makes it up while speaking. */
  setLevel(level: number | null) {
    this.pretend = level === null;
    if (level !== null) this.level = level;
  }
  emote(state: Emote | AvatarState) {
    const seconds = EMOTE_SECONDS[state as Emote] ?? 2.4;
    this.asleep = state === "sleeping";
    this.chasing = null;
    this.alone = 0;
    this.act = this.asleep ? null : { state, until: this.now + seconds };
    if (this.avatar && !this.asleep) this.avatar.goal = null;
  }
  comeHere() {
    this.go(new THREE.Vector3(0, 0, 1.3));
  }
  play() {
    const ball = this.world.find((i) => !!i.def.roll);
    if (ball) this.chase(ball, 4);
    else this.emote("dance");
  }
  nap() {
    const bed = this.world.find((i) => !!i.def.seat);
    this.act = null;
    this.chasing = null;
    if (bed)
      this.sit(bed, () => {
        this.asleep = true;
      });
    else this.asleep = true;
  }
  rest() {
    const seat = this.world.find((i) => !!i.def.seat);
    if (seat) this.sit(seat);
    else this.comeHere();
  }

  // -- the page's controls: the space
  async enter(space: SpaceId, layout: Placed[] | null) {
    this.heading = space;
    // The first space has nothing before it to stay in meanwhile.
    if (this.world.entered) await this.furnish(space);
    if (!this.gone && this.heading === space) this.arrive(space, layout);
  }
  private arrive(space: SpaceId, layout: Placed[] | null) {
    this.leaveSeat();
    this.chasing = null;
    this.gazeAt = null;
    this.select(null);
    this.world.enter(space, layout, this.options.calm);
    const a = this.avatar;
    if (a) {
      a.fall();
      a.gravity = this.world.gravity;
      a.goal = null;
      if (!this.options.calm) {
        a.group.position.set(0, 0, 0.9);
        this.grow = 0.6;
      }
    }
    this.act = null;
    this.asleep = false;
    this.next = 2.5;
    this.sounds.play("whoosh");
  }
  setTime(time: Time) {
    this.world.setTime(time);
  }
  resetSpace() {
    const id = this.world.id;
    this.arrive(id, null);
    this.world.onChange?.();
  }
  edit(on: boolean) {
    this.editing = on;
    if (!on) this.select(null);
    else {
      this.act = null;
      this.chasing = null;
    }
  }
  add(kind: ItemKind) {
    const it = this.world.add(kind);
    if (it) {
      this.select(it);
      this.sounds.play("pop");
    }
    return !!it;
  }
  turnSelected(by: number) {
    if (this.selected) this.world.rotate(this.selected, by);
  }
  sizeSelected(by: number) {
    if (this.selected) {
      this.world.resize(this.selected, by);
      this.sounds.play("pop");
    }
  }
  removeSelected() {
    const it = this.selected;
    if (!it) return;
    if (this.seat === it) this.leaveSeat();
    this.select(null);
    this.world.remove(it);
    this.sounds.play("land");
  }
  private select(it: Item | null) {
    if (it === this.selected) return;
    this.selected = it;
    this.options.onSelect?.(it ? { kind: it.kind } : null);
  }

  recolor(colors: StageOptions["colors"]) {
    this.options.colors = colors;
    this.world.recolor(colors.room);
    this.marker.material.color.copy(colors.room.primary);
    this.halo.material.color.copy(colors.room.primary);
    for (const a of this.cast.values()) void a.then((x) => x.fx.recolor(colors.effects));
  }
  /** Where the speech bubble's tail points, in canvas pixels. */
  anchor(out: { x: number; y: number }) {
    if (!this.avatar) return false;
    this.toScreen(this.avatar.head(this.tmp), out);
    return true;
  }
  /** Where the tools of the chosen thing go. */
  chosenAt(out: { x: number; y: number }) {
    if (!this.selected) return false;
    this.toScreen(this.tmp.copy(this.selected.root.position).setY(0), out);
    return true;
  }
  private tmp = new THREE.Vector3();
  private toScreen(p: THREE.Vector3, out: { x: number; y: number }) {
    const v = p.project(this.camera);
    out.x = (v.x * 0.5 + 0.5) * this.size.w;
    out.y = (-v.y * 0.5 + 0.5) * this.size.h;
  }
  /** What it is doing right now (tests read it). */
  get doing() {
    return this.avatar?.state ?? "idle";
  }

  dispose() {
    this.gone = true;
    this.stop.forEach((f) => f());
    this.sounds.close();
    this.renderer.dispose();
    // the browser keeps few 3D contexts alive: give this one back now, not when memory is swept
    this.renderer.forceContextLoss();
  }

  // -- one frame
  private frame() {
    this.timer.update();
    this.keepPace(this.timer.getDelta());
    const dt = Math.min(this.timer.getDelta(), 1 / 20);
    this.now += dt;
    const { calm } = this.options,
      a = this.avatar;
    this.resize();
    this.carry(dt);
    if (a) {
      this.behave(dt, a);
      if (this.seat) {
        const s = this.seat,
          at = s.root.position;
        if (a.sitting) {
          if (!a.busy) a.ride(at.x, at.y + s.def.seat! * s.size * Math.min(1.1, s.pop), at.z);
        } else if (!a.busy) this.seat = null;
      }
      if (this.pretend) {
        const t = this.now,
          word =
            0.42 +
            0.4 * Math.sin(t * 20.4) * (0.6 + 0.4 * Math.sin(t * 4.7)) +
            0.22 * Math.sin(t * 11 + 1.9);
        this.level = clamp(word * (Math.sin(t * 2.1) > -0.86 ? 1 : 0.05));
      }
      const talking = a.state === "speaking" || a.state === "listening";
      a.update(dt, {
        level: talking ? this.level : 0,
        watch: this.attention(a),
        camera: this.camera,
        calm,
      });
      this.grow = damp(this.grow, 1, 9, dt);
      a.group.scale.setScalar(Math.max(0.001, this.grow));
      if (!a.sitting && !a.busy && !a.airborne) {
        // it never stands inside the furniture, even when you put it on its feet
        const free = this.world.allow(this.tmp.copy(a.group.position), a.radius * 0.6);
        a.group.position.lerp(free, a.walk > 0.05 ? 1 : 1 - Math.exp(-6 * dt));
      }
      this.touchBalls(a);
    }
    this.world.update(dt, this.now, calm);
    if (this.world.items.some((i) => i.kind === "radio" && i.made.on?.()))
      this.sounds.radio(this.now);
    this.scene.environmentIntensity = this.world.shine;
    this.marks(dt);
    this.shoot(dt, a);
    this.paintSky();
    if (a) {
      const away = this.camera.position.distanceTo(a.group.position),
        seen = 2 * away * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
      a.detail((this.size.h * this.renderer.getPixelRatio() * a.group.scale.y) / seen);
    }
    this.renderer.render(this.scene, this.camera);
  }
  private marks(dt: number) {
    const m = this.marker,
      h = this.halo,
      s = this.selected;
    m.material.opacity = damp(m.material.opacity, 0, 2.6, dt);
    m.scale.setScalar(1 + 0.5 * (1 - m.material.opacity));
    h.material.opacity = damp(h.material.opacity, s ? 0.9 : 0, 12, dt);
    if (s) {
      h.position.set(s.root.position.x, 0.035, s.root.position.z);
      h.scale.setScalar(
        damp(h.scale.x, (s.def.r * s.size + 0.22) * (1 + 0.03 * Math.sin(this.now * 5)), 14, dt),
      );
    }
  }
  private paintSky() {
    const { top, low } = this.world.sky,
      text = `${top.getHexString()}${low.getHexString()}`;
    if (text === this.skyText) return;
    this.skyText = text;
    this.options.onSky?.(`#${top.getHexString()}`, `#${low.getHexString()}`);
  }

  // -- what it does
  /** The hand first, then the page's state; alone it wanders, plays, sits, looks around, and in the end sleeps. */
  private behave(dt: number, a: Avatar) {
    if (a.held) {
      a.setState("carried");
      return;
    }
    // Answering comes before anything else. Listening does not: through most of a call it
    // listens, and it still plays when the user touches something or asks for a move.
    if (this.asked !== "idle" && !this.free) {
      a.setState(this.asked);
      return;
    }
    if (a.airborne && a.state === "carried") return;
    if (this.act && this.now > this.act.until) this.act = null;
    if (this.act) {
      a.setState(this.act.state);
      return;
    }
    if (this.asleep && this.asked === "listening" && this.level > WAKE_LEVEL) this.asleep = false;
    if (this.asleep) {
      a.setState("sleeping");
      return;
    }
    a.setState(this.asked);
    if (this.asked === "listening" && !this.chasing) return;
    this.alone += dt;
    if (this.chasing) {
      this.follow(a);
      return;
    }
    if (this.options.calm || this.editing) return;
    this.next -= dt;
    if (this.next > 0 || a.goal || a.busy) return;
    this.next = (this.seat ? 14 : 6) + Math.random() * 8;
    if (this.alone > NAP_AFTER) {
      this.nap();
      return;
    }
    const dice = Math.random();
    if (dice < 0.45) this.stroll();
    else if (dice < 0.8) {
      const it = this.world.find((i) => i !== this.seat && !i.held && !i.def.roll);
      if (it) this.use(it, false);
      else this.stroll();
    } else if (dice < 0.88) {
      const ball = this.world.find((i) => !!i.def.roll);
      if (ball) this.chase(ball, 1);
    } else this.emote("thinking");
  }
  private stroll() {
    const angle = Math.random() * Math.PI * 2,
      far = 0.5 + Math.random() * 2;
    this.go(new THREE.Vector3(Math.sin(angle) * far, 0, Math.cos(angle) * far * 0.8 + 0.2));
  }

  /** Do with a thing what one does with it. `tapped`: the user just touched it. */
  private use(it: Item, tapped: boolean) {
    const a = this.avatar;
    if (!a) return;
    const near = (then: () => void) => {
      const at = it.root.position,
        d = a.group.position.clone().sub(at).setY(0);
      if (d.lengthSq() < 0.01) d.set(0, 0, 1);
      d.z += 0.8; // rather on the viewer's side
      this.go(at.clone().add(d.normalize().multiplyScalar(it.def.r * it.size + a.radius)), then);
      this.gazeAt = { item: it, until: this.now + 6 };
    };
    const on = it.made.on?.() ?? true;
    switch (it.def.draw) {
      case "sit":
        this.sit(it);
        return;
      case "kick":
        this.chase(it, tapped ? 3 : 1);
        return;
      case "dance":
        near(() => {
          if (it.made.on?.() ?? true) this.emote("dance");
        });
        return;
      case "startle":
        if (tapped) {
          this.act = { state: "surprised", until: this.now + 1.3 };
          this.gazeAt = { item: it, until: this.now + 5 };
        } else near(() => {});
        return;
      case "warm":
        near(() => {
          if (on && tapped) this.emote("happy");
        });
        return;
      case "cheer":
        if (tapped) {
          this.gazeAt = { item: it, until: this.now + 3 };
          this.emote("yes");
        } else near(() => {});
        return;
      case "look":
        near(() => {
          if (tapped) this.emote("yes");
        });
    }
  }
  private sit(it: Item, then?: () => void) {
    const a = this.avatar;
    if (!a || !it.def.seat) return;
    if (this.seat === it && a.sitting) {
      a.poke(-0.6);
      then?.();
      return;
    }
    const at = it.root.position,
      d = a.group.position.clone().sub(at).setY(0);
    if (d.lengthSq() < 0.01) d.set(0, 0, 1);
    const from = at.clone().add(d.normalize().multiplyScalar(it.def.r * it.size + a.radius * 0.8));
    this.seat = null;
    this.go(from, () => {
      if (!this.world.items.includes(it) || it.held) return;
      const p = it.root.position;
      this.seat = it;
      this.sounds.play("boing");
      a.sitOn(p.x, p.y + it.def.seat! * it.size, p.z, it.def.r * it.size, () => {
        it.popV -= 2.4;
        this.next = 18;
        then?.();
      });
    });
  }
  private leaveSeat() {
    if (this.seat) {
      this.seat = null;
      this.avatar?.fall();
    }
  }

  private go(to: THREE.Vector3, then?: () => void) {
    const a = this.avatar;
    if (!a) return;
    a.speed = 1.15;
    a.goal = this.world.allow(to, a.radius * 0.72);
    a.onArrive = then ?? null;
  }

  /** After the ball: run to it; touchBalls() does the kick. */
  private chase(ball: Item, kicks: number) {
    this.chasing = { ball, kicks, last: 0 };
    this.asleep = false;
    this.act = null;
    this.alone = 0;
  }
  private follow(a: Avatar) {
    const { ball } = this.chasing!;
    if (!this.world.items.includes(ball)) {
      this.chasing = null;
      return;
    }
    if (ball.held) {
      a.goal = null;
      return;
    } // you have it: it waits and watches
    a.speed = 1.9;
    a.onArrive = null;
    a.goal = new THREE.Vector3(ball.root.position.x, 0, ball.root.position.z);
  }
  private touchBalls(a: Avatar) {
    if (a.airborne || a.sitting || a.busy) return;
    for (const it of this.world.items) {
      if (!it.def.roll || it.held) continue;
      const r = it.def.roll * it.size,
        b = it.root.position,
        at = a.group.position,
        dx = b.x - at.x,
        dz = b.z - at.z,
        d = Math.hypot(dx, dz) || 1,
        need = a.radius * 0.8 + r;
      if (d > need || b.y > a.top) continue;
      const c = this.chasing?.ball === it && this.free ? this.chasing : null;
      const force = c ? 3.6 : a.walk > 0.2 ? 1.5 : 0.6;
      // a kick goes roughly back to the middle, so the game stays on the ground
      const way = Math.atan2(dx, dz),
        aim = way + (c ? wrap(Math.atan2(-b.x, -b.z) - way) * 0.45 : 0);
      if (Math.hypot(it.v.x, it.v.z) < force) {
        it.v.x = Math.sin(aim) * force;
        it.v.z = Math.cos(aim) * force;
        if (c) it.v.y = 2.2;
      }
      b.x = at.x + (dx / d) * (need + 0.01);
      b.z = at.z + (dz / d) * (need + 0.01);
      if (!c || this.now - c.last < 0.5) continue;
      c.last = this.now;
      a.kick = 1;
      a.poke(0.6);
      this.sounds.play("kick");
      if (--c.kicks > 0) continue;
      this.chasing = null;
      a.goal = null;
    }
  }

  private attention(a: Avatar) {
    const p = this.press;
    if (p?.moved && p.what && p.what !== "avatar")
      return this.watch.copy(p.what.root.position).setY(p.what.root.position.y + 0.5);
    if (this.chasing) return this.chasing.ball.root.position;
    if (this.gazeAt && this.now < this.gazeAt.until && this.free)
      return this.watch.copy(this.gazeAt.item.root.position).setY(1);
    if (a.walk > 0.25) return null;
    if (this.selected) return this.watch.copy(this.selected.root.position).setY(0.6);
    if (this.hovering) {
      // a point under the pointer, a little in front of the character
      this.ray.setFromCamera(this.pointer, this.camera);
      const to = this.camera.position.clone().sub(a.group.position).setY(0).normalize();
      const front = a.group.position.clone().addScaledVector(to, 1.5);
      if (
        this.ray.ray.intersectPlane(
          new THREE.Plane().setFromNormalAndCoplanarPoint(to, front),
          this.watch,
        )
      )
        return this.watch;
    }
    return this.watch.copy(this.camera.position);
  }

  // -- the camera
  private shoot(dt: number, a: Avatar | null) {
    const o = this.orbit,
      tall = this.size.w < this.size.h;
    o.yaw = damp(o.yaw, o.wantYaw, 8, dt);
    o.pitch = damp(o.pitch, o.wantPitch, 8, dt);
    o.zoom = damp(o.zoom, o.wantZoom, 8, dt);
    const talk =
        a && !this.editing && ["listening", "speaking", "thinking", "waking"].includes(this.asked),
      close = this.editing ? 1.06 : talk ? 0.8 : 1;
    this.near = damp(this.near, close, 2.4, dt);
    const at = a?.group.position ?? new THREE.Vector3(),
      follow = this.editing ? 0 : tall ? 0.85 : talk ? 0.7 : 0.25;
    const still = this.press?.moved && this.press.what; // your hand is busy: the view waits
    if (!still) {
      this.focus.x = damp(this.focus.x, at.x * follow, 2.6, dt);
      this.focus.z = damp(this.focus.z, this.editing ? 0 : at.z * 0.3, 2.6, dt);
    }
    if (!still)
      this.focus.y = damp(this.focus.y, (tall ? 1.35 : 1.28) + 0.35 * Math.min(1.5, at.y), 5, dt);
    const half = Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2));
    const far =
      Math.max(
        (tall ? (this.editing ? 2.9 : 2.05) : 4) / (half * this.camera.aspect),
        2.45 / half,
      ) *
      this.near *
      o.zoom;
    this.camera.position.set(
      this.focus.x + Math.sin(o.yaw) * Math.cos(o.pitch) * far,
      this.focus.y + Math.sin(o.pitch) * far,
      this.focus.z + Math.cos(o.yaw) * Math.cos(o.pitch) * far,
    );
    this.camera.lookAt(this.focus);
  }
  private paces: number[] = [];
  /**
   * A graphics card that can't keep up draws fewer pixels, fewer still the
   * further behind it is. It goes by the middle frame of a second, so one
   * hiccup changes nothing, and never back up, or it would keep changing its mind.
   */
  private keepPace(took: number) {
    if (!this.avatar || took <= 0) return;
    this.paces.push(Math.min(took, 0.5));
    if (this.paces.length < 5 || this.paces.reduce((a, b) => a + b, 0) < 1) return;
    const middle = this.paces.sort((a, b) => a - b)[this.paces.length >> 1],
      sharp = this.renderer.getPixelRatio();
    this.paces = [];
    if (middle > SLOW_FRAME && sharp > LEAST_SHARP)
      this.renderer.setPixelRatio(
        Math.max(LEAST_SHARP, sharp * clamp(Math.sqrt(1 / 50 / middle), 0.5, 0.85)),
      );
  }
  private resize() {
    const w = this.canvas.clientWidth || 1,
      h = this.canvas.clientHeight || 1;
    if (w === this.size.w && h === this.size.h && this.cover === this.size.cover) return;
    if (w !== this.size.w || h !== this.size.h) this.renderer.setSize(w, h, false);
    this.size = { w, h, cover: this.cover };
    this.camera.aspect = w / h;
    this.camera.setViewOffset(w, h, 0, this.cover / 2, w, h);
  }

  // -- the hand. Tap: use it. Drag a thing or the character: lift it, and throw it if it rolls.
  // Drag the empty space: look around.
  private listen() {
    const c = this.canvas;
    const on = <K extends keyof HTMLElementEventMap>(
      name: K,
      f: (e: HTMLElementEventMap[K]) => void,
      o?: AddEventListenerOptions,
    ) => {
      c.addEventListener(name, f, o);
      this.stop.push(() => c.removeEventListener(name, f, o));
    };
    const aim = (e: PointerEvent) => {
      const b = c.getBoundingClientRect();
      this.pointer.set(
        ((e.clientX - b.left) / b.width) * 2 - 1,
        -((e.clientY - b.top) / b.height) * 2 + 1,
      );
    };
    on("pointermove", (e) => {
      aim(e);
      this.hovering = true;
      const p = this.press;
      if (!p) {
        c.style.cursor = this.pick() ? "pointer" : "grab";
        return;
      }
      if (e.pointerId !== p.id) return;
      const dx = e.clientX - p.x,
        dy = e.clientY - p.y;
      if (!p.moved) {
        if (Math.hypot(dx, dy) < 7) return;
        p.moved = true;
        c.style.cursor = "grabbing";
        if (p.what) this.lift(p);
      }
      if (p.what) return; // carry() does it, every frame
      this.orbit.wantYaw = clamp(p.yaw - dx * 0.006, -1.05, 1.05);
      this.orbit.wantPitch = clamp(p.pitch + dy * 0.004, 0.06, 0.8);
    });
    on("pointerdown", (e) => {
      if (this.press) return;
      aim(e);
      try {
        c.setPointerCapture(e.pointerId);
      } catch {
        /* the pointer is already gone */
      }
      const what = this.pick();
      this.press = {
        x: e.clientX,
        y: e.clientY,
        id: e.pointerId,
        moved: false,
        yaw: this.orbit.wantYaw,
        pitch: this.orbit.wantPitch,
        what,
        off: new THREE.Vector3(),
        at: new THREE.Vector3(),
        v: new THREE.Vector3(),
      };
    });
    const end = (e: PointerEvent, cancel: boolean) => {
      const p = this.press;
      if (!p || e.pointerId !== p.id) return;
      this.press = null;
      c.style.cursor = "grab";
      if (p.moved && p.what) this.release(p);
      else if (!p.moved && !cancel) this.tap(p.what);
      if (e.pointerType === "touch") this.hovering = false;
    };
    on("pointerup", (e) => {
      aim(e);
      end(e, false);
    });
    on("pointercancel", (e) => end(e, true));
    on("pointerleave", () => {
      this.hovering = false;
    });
    on(
      "wheel",
      (e) => {
        e.preventDefault();
        this.orbit.wantZoom = clamp(this.orbit.wantZoom * Math.exp(e.deltaY * 0.001), 0.5, 1.25);
      },
      { passive: false },
    );
  }
  private floorAt(out: THREE.Vector3, height = 0) {
    this.ray.setFromCamera(this.pointer, this.camera);
    this.level0.constant = -height;
    if (!this.ray.ray.intersectPlane(this.level0, out)) return false;
    out.y = 0;
    const far = Math.hypot(out.x, out.z),
      edge = FLOOR - 0.15;
    if (far > edge) {
      out.x *= edge / far;
      out.z *= edge / far;
    }
    return true;
  }
  private level0 = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private lift(p: Press) {
    this.alone = 0;
    const root = p.what === "avatar" ? this.avatar!.group : (p.what as Item).root;
    if (this.floorAt(p.at, p.what === "avatar" ? WAIST : 0))
      p.off.copy(root.position).setY(0).sub(p.at);
    if (p.off.length() > 1.6) p.off.setLength(1.6);
    this.sounds.play("lift");
    if (p.what === "avatar") {
      this.leaveSeat();
      this.asleep = false;
      this.act = null;
      this.chasing = null;
    } else if (this.editing) this.select(p.what as Item);
  }
  private carry(dt: number) {
    const p = this.press;
    if (!p?.moved || !p.what) return;
    const to = this.tmp;
    if (!this.floorAt(to, p.what === "avatar" ? WAIST : 0)) return;
    p.v.lerp(to.clone().sub(p.at).divideScalar(Math.max(dt, 1e-3)), 1 - Math.exp(-14 * dt));
    p.at.copy(to);
    p.off.multiplyScalar(Math.exp(-3 * dt));
    const spot = to
      .clone()
      .add(p.off)
      .setY(p.what === "avatar" ? 0.4 : 0);
    if (p.what !== "avatar") {
      p.what.held = spot;
      return;
    }
    this.avatar!.held = spot;
  }
  private release(p: Press) {
    if (p.what !== "avatar") {
      const it = p.what as Item,
        v = p.v.clone().setY(0).clampLength(0, 7);
      if (it.def.roll) v.y = Math.min(4, 0.6 + v.length() * 0.45);
      else v.set(0, 0, 0);
      this.world.drop(it, v);
      this.sounds.play(it.def.roll ? "whoosh" : "land");
      if (it.def.roll && !this.editing && v.length() > 1.4 && this.free) this.chase(it, 1);
      return;
    }
    const a = this.avatar!,
      at = a.group.position,
      seat = this.world.items.find(
        (i) =>
          i.def.seat &&
          Math.hypot(i.root.position.x - at.x, i.root.position.z - at.z) < i.def.r * i.size + 0.4,
      );
    a.held = null;
    if (seat) {
      const s = seat.root.position;
      this.seat = seat;
      a.sitOn(s.x, seat.def.seat! * seat.size, s.z, seat.def.r * seat.size, () => {
        seat.popV -= 2.4;
      });
    }
    this.next = seat ? 25 : 5; // where you put it, it stays for a while
  }
  private pick(): Item | "avatar" | null {
    this.ray.setFromCamera(this.pointer, this.camera);
    const mine = this.avatar
      ? (this.ray.intersectObject(this.avatar.group, true)[0]?.distance ?? Infinity)
      : Infinity;
    const hit = this.ray.intersectObjects(
      this.world.items.map((i) => i.root),
      true,
    )[0];
    if (mine === Infinity && !hit) return null;
    return mine <= (hit?.distance ?? Infinity) ? "avatar" : (hit.object.userData.item as Item);
  }
  private tap(what: Press["what"]) {
    const a = this.avatar;
    this.alone = 0;
    if (!a) return;
    if (this.editing) {
      this.select(what && what !== "avatar" ? what : null);
      return;
    }
    if (what === "avatar") {
      a.poke();
      a.goal = null;
      this.sounds.play("pop");
      this.asleep = false;
      this.chasing = null;
      // a touch gets a small answer: a look, a nod, a greeting
      if (this.free)
        this.act = {
          state: (["yes", "happy", "wave"] as const)[this.pokes++ % 3],
          until: this.now + 1.6,
        };
      return;
    }
    if (what) {
      this.world.tap(what);
      this.asleep = false;
      this.sounds.play(what.def.seat ? "boing" : what.def.roll ? "kick" : "chime");
      if (what.def.roll) {
        const away = what.root.position.clone().sub(this.camera.position).setY(0).normalize();
        what.v.set(away.x * 3 + (Math.random() - 0.5) * 2, 2.4, away.z * 3);
      }
      if (this.free) {
        this.act = null;
        this.use(what, true);
      }
      return;
    }
    const spot = new THREE.Vector3();
    this.ray.setFromCamera(this.pointer, this.camera);
    if (!this.ray.ray.intersectPlane(UP, spot) || spot.length() > FLOOR + 0.2) return;
    this.asleep = false;
    this.chasing = null;
    this.act = null;
    this.gazeAt = null;
    this.next = 5;
    this.go(spot);
    this.marker.position.set(a.goal!.x, 0.035, a.goal!.z);
    this.marker.material.opacity = 1;
  }
}

function wrap(x: number) {
  return Math.atan2(Math.sin(x), Math.cos(x));
}
function reflections(r: THREE.WebGLRenderer) {
  const pm = new THREE.PMREMGenerator(r),
    t = pm.fromScene(new RoomEnvironment(), 0.04).texture;
  pm.dispose();
  return t;
}

/**
 * Small pictures of things, for the trays, one at a time: the page goes on in between, and each is shown
 * as it comes. One throwaway renderer draws them all. `stopped` says that nobody waits for them any more.
 */
export async function portraits(
  things: Record<string, () => THREE.Object3D | null>,
  onPicture: (id: string, url: string) => void,
  stopped: () => boolean,
  px = 112,
) {
  const pause = () => new Promise<void>((next) => window.setTimeout(next, 0));
  await pause();
  if (stopped()) return;
  const canvas = document.createElement("canvas"),
    r = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      preserveDrawingBuffer: true,
    });
  r.setSize(px, px, false);
  r.toneMapping = THREE.NeutralToneMapping;
  const scene = new THREE.Scene(),
    cam = new THREE.PerspectiveCamera(24, 1, 0.01, 60),
    sun = new THREE.DirectionalLight(0xfff4e6, 2.4);
  scene.environment = reflections(r);
  scene.environmentIntensity = 0.55;
  sun.position.set(-2, 4, 3);
  scene.add(sun, new THREE.HemisphereLight(0xffffff, 0xd8d0ff, 0.8));
  for (const [id, make] of Object.entries(things)) {
    await pause();
    if (stopped()) break;
    const o = make();
    if (!o) continue;
    scene.add(o);
    const ball = new THREE.Box3().setFromObject(o).getBoundingSphere(new THREE.Sphere()),
      far = (ball.radius * 0.98) / Math.sin(THREE.MathUtils.degToRad(12));
    cam.position.set(
      ball.center.x + far * 0.42,
      ball.center.y + far * 0.34,
      ball.center.z + far * 0.84,
    );
    cam.lookAt(ball.center);
    await r.compileAsync(scene, cam);
    r.render(scene, cam);
    onPicture(id, canvas.toDataURL("image/webp", 0.9));
    scene.remove(o);
  }
  r.dispose();
  r.forceContextLoss();
}
