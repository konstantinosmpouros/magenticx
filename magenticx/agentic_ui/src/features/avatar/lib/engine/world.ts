/**
 * The space the character is in right now: its ground and light, and the things that stand in it. The
 * things can be moved, thrown, switched on, added and taken away; the page keeps the layout.
 */
import * as THREE from "three";

import { isItem, itemDef, type ItemDef, type ItemKind, type Made } from "./items";
import { accent, accentPale, accentSoft, quiet } from "./kit";
import {
  FLOOR,
  groundOf,
  SPACES,
  type Ground,
  type Mood,
  type Placed,
  type SpaceId,
  type Time,
} from "./spaces";

export type RoomColors = {
  page: THREE.Color;
  primary: THREE.Color;
  ink: THREE.Color;
  dark: boolean;
};
export type Item = {
  kind: ItemKind;
  def: ItemDef;
  made: Made;
  root: THREE.Group;
  size: number;
  turn: number;
  v: THREE.Vector3;
  held: THREE.Vector3 | null;
  /** 0 → 1 as it arrives, with a little overshoot. */
  pop: number;
  popV: number;
  wait: number;
};

/**
 * three.js works out every lamp for every dot of the picture, also those that are off or too far to
 * reach it, which most are. This passes them over; the picture is the same.
 */
THREE.ShaderChunk.lights_fragment_begin = THREE.ShaderChunk.lights_fragment_begin.replace(
  /(getPointLightInfo\([\s\S]*?)(RE_Direct\()/,
  "$1if ( directLight.visible ) $2",
);

const damp = THREE.MathUtils.damp;
const WALK = FLOOR - 0.75;
/** The most things a space holds. */
export const MAX_ITEMS = 22;

export class World {
  readonly group = new THREE.Group();
  readonly key = new THREE.DirectionalLight(0xffffff, 2);
  readonly fill = new THREE.HemisphereLight(0xffffff, 0xffffff, 1);
  items: Item[] = [];
  id: SpaceId = "room";
  time: Time = "day";
  gravity = 1;
  shine = 0.5; // the scene's reflections
  sky = { top: new THREE.Color(), low: new THREE.Color() };
  /** Told whenever the user changed the layout. */
  onChange: (() => void) | null = null;

  private ground: Ground | null = null;
  private stand = new THREE.Group(); // the ground and its things: they arrive and leave together
  private night = 0;
  private lamps = Array.from({ length: 4 }, () => new THREE.PointLight(0xffffff, 0, 6.5, 1.6)); // always four: a changing number of lights would rebuild every material
  private theme: RoomColors | null = null;
  private skies: Record<Time, [string, string]> = {
    day: SPACES.room.day.sky,
    night: SPACES.room.night.sky,
  };
  private stars: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  private bits: {
    mesh: THREE.InstancedMesh;
    list: { p: THREE.Vector3; v: THREE.Vector3; life: number; size: number; spin: number }[];
    next: number;
  };
  private o = new THREE.Object3D();

  constructor() {
    this.key.position.set(-3.6, 6.6, 4.6);
    this.key.castShadow = true;
    this.key.shadow.mapSize.set(2048, 2048);
    this.key.shadow.radius = 6;
    this.key.shadow.bias = -0.0004;
    this.key.shadow.normalBias = 0.03;
    Object.assign(this.key.shadow.camera, {
      left: -4.8,
      right: 4.8,
      top: 4.8,
      bottom: -4.8,
      near: 1,
      far: 18,
    });
    this.group.add(this.stand, this.key, this.fill, ...this.lamps);

    const at: number[] = [];
    for (let i = 0; i < 420; i++) {
      const a = Math.random() * Math.PI * 2,
        h = Math.random() * 0.95 - 0.12,
        r = Math.sqrt(1 - h * h);
      at.push(24 * r * Math.cos(a), 24 * h, 24 * r * Math.sin(a));
    }
    this.stars = new THREE.Points(
      new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(at, 3)),
      new THREE.PointsMaterial({
        color: "#ffffff",
        size: 0.085,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      }),
    );
    this.group.add(this.stars);

    const mesh = new THREE.InstancedMesh(
      new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshStandardMaterial({ roughness: 0.6 }),
      90,
    );
    mesh.frustumCulled = false;
    this.o.scale.setScalar(0);
    this.o.updateMatrix();
    for (let i = 0; i < 90; i++) {
      mesh.setMatrixAt(i, this.o.matrix);
      mesh.setColorAt(i, new THREE.Color());
    }
    this.group.add(mesh);
    this.bits = {
      mesh,
      next: 0,
      list: Array.from({ length: 90 }, () => ({
        p: new THREE.Vector3(),
        v: new THREE.Vector3(),
        life: 0,
        size: 0,
        spin: 0,
      })),
    };
  }

  // -- the space
  enter(id: SpaceId, layout: Placed[] | null, calm: boolean) {
    this.id = id;
    const space = SPACES[id];
    this.gravity = space.gravity;
    if (this.ground) {
      this.stand.remove(this.ground.root);
      free(this.ground.root);
    }
    for (const it of this.items) {
      this.stand.remove(it.root);
      free(it.root);
    }
    this.items = [];
    this.ground = groundOf(id);
    this.stand.add(this.ground.root);
    (layout ?? space.layout).forEach((p, i) => {
      if (isItem(p.kind)) this.place(p, calm ? 0 : 0.12 + i * 0.07);
    });
    this.stand.scale.setScalar(calm ? 1 : 0.82);
    this.light(1);
  }
  /** Whether there is a space at all yet. */
  get entered() {
    return this.ground !== null;
  }
  setTime(time: Time) {
    this.time = time;
  }
  reset() {
    this.enter(this.id, null, false);
  }

  recolor(c: RoomColors) {
    this.theme = c;
    this.roomPaint();
    const white = new THREE.Color("#ffffff"),
      hex = (a: THREE.Color, b: THREE.Color, k: number) =>
        `#${a.clone().lerp(b, k).getHexString()}`;
    this.skies = {
      day: [hex(white, c.primary, 0.04), hex(white, c.primary, 0.22)],
      night: [
        hex(new THREE.Color("#07060c"), c.primary, 0.02),
        hex(new THREE.Color("#121019"), c.primary, 0.12),
      ],
    };
  }
  /** The accents live by the theme and by the hour. */
  private roomPaint() {
    if (!this.theme) return;
    const { primary } = this.theme,
      base = new THREE.Color("#f6f4fa").lerp(new THREE.Color("#2b2833"), this.night * 0.72),
      strong = quiet(`#${primary.getHexString()}`);
    accent.color.copy(base).lerp(strong, 0.66);
    accentSoft.color.copy(base).lerp(strong, 0.27);
    accentPale.color.copy(base).lerp(strong, 0.07);
  }

  private light(k: number) {
    const to: Mood = SPACES[this.id][this.time],
      sky = this.id === "room" ? this.skies[this.time] : to.sky;
    const c = new THREE.Color();
    this.night += ((this.time === "night" ? 1 : 0) - this.night) * k;
    this.sky.top.lerp(c.copy(quiet(sky[0])), k);
    this.sky.low.lerp(c.copy(quiet(sky[1])), k);
    this.key.color.lerp(c.set(to.key), k);
    this.fill.color.lerp(c.set(to.fill), k);
    this.fill.groundColor.lerp(c.set(to.ground), k);
    this.key.intensity += (to.keyPower - this.key.intensity) * k;
    this.fill.intensity += (to.fillPower - this.fill.intensity) * k;
    this.shine += (to.shine - this.shine) * k;
    this.stars.material.opacity += (to.stars - this.stars.material.opacity) * k;
    this.stars.visible = this.stars.material.opacity > 0.02;
    this.roomPaint();
  }

  // -- the things
  private place(p: Placed, wait = 0): Item {
    const def = itemDef(p.kind),
      made = def.make(),
      root = made.root;
    root.position.set(p.x, 0, p.z);
    root.rotation.y = p.turn ?? 0;
    const it: Item = {
      kind: p.kind,
      def,
      made,
      root,
      size: p.size ?? 1,
      turn: p.turn ?? 0,
      v: new THREE.Vector3(),
      held: null,
      pop: 0.001,
      popV: 0,
      wait,
    };
    root.scale.setScalar(0.001);
    root.traverse((o) => {
      o.userData.item = it;
    });
    this.stand.add(root);
    this.items.push(it);
    return it;
  }
  get full() {
    return this.items.length >= MAX_ITEMS;
  }
  add(kind: ItemKind) {
    if (this.full) return null;
    // the free spot nearest to the front middle
    let best = { x: 0, z: 1.6 },
      room = -Infinity;
    for (let i = 0; i < 60; i++) {
      const a = i * 2.4,
        r = 0.4 + 0.38 * Math.sqrt(i),
        x = r * Math.sin(a),
        z = 0.7 + r * Math.cos(a);
      if (Math.hypot(x, z) > FLOOR - 0.6) continue;
      const free =
        Math.min(
          1.1,
          ...this.items.map(
            (o) =>
              Math.hypot(o.root.position.x - x, o.root.position.z - z) -
              o.def.r * o.size -
              itemDef(kind).r,
          ),
        ) -
        0.02 * i;
      if (free > room) {
        room = free;
        best = { x, z };
      }
    }
    const it = this.place({ kind, ...best });
    it.root.position.y = 0.5;
    this.onChange?.();
    return it;
  }
  remove(it: Item) {
    this.items = this.items.filter((o) => o !== it);
    this.stand.remove(it.root);
    this.burst(it.root.position, { colors: ["#ffffff", "#e6e0f2"], count: 12, y: 0.4, force: 1.6 });
    free(it.root);
    this.onChange?.();
  }
  resize(it: Item, by: number) {
    it.size = THREE.MathUtils.clamp(it.size * by, 0.5, 1.8);
    it.popV += 0.4;
    this.onChange?.();
  }
  rotate(it: Item, by: number) {
    it.turn += by;
    this.onChange?.();
  }
  drop(it: Item, throwAt?: THREE.Vector3) {
    it.held = null;
    if (throwAt) it.v.copy(throwAt);
    this.onChange?.();
  }
  tap(it: Item) {
    it.made.tap?.();
    it.popV += 0.5;
    if (it.made.burst && it.made.on?.() !== false)
      this.burst(it.root.position, it.made.burst, it.size);
  }
  layout(): Placed[] {
    const n = (x: number) => Math.round(x * 100) / 100;
    return this.items.map((i) => ({
      kind: i.kind,
      x: n(i.root.position.x),
      z: n(i.root.position.z),
      turn: n(i.turn),
      size: n(i.size),
    }));
  }
  find(test: (i: Item) => boolean) {
    const list = this.items.filter(test);
    return list[Math.floor(Math.random() * list.length)] ?? null;
  }

  /** Little pieces flying out: leaves, sand, confetti. */
  burst(
    at: THREE.Vector3,
    b: { colors: string[]; count: number; y: number; force: number },
    size = 1,
  ) {
    for (let i = 0; i < b.count; i++) {
      const k = this.bits.next++ % 90,
        p = this.bits.list[k],
        a = Math.random() * Math.PI * 2,
        r = 0.15 + Math.random() * 0.4;
      p.p.set(at.x + r * Math.cos(a), at.y + b.y * size, at.z + r * Math.sin(a));
      p.v.set(
        Math.cos(a) * (0.4 + Math.random()) * b.force * 0.6,
        (0.5 + Math.random()) * b.force,
        Math.sin(a) * (0.4 + Math.random()) * b.force * 0.6,
      );
      p.life = 1;
      p.size = 0.03 + Math.random() * 0.035;
      p.spin = Math.random() * 6;
      this.bits.mesh.setColorAt(k, new THREE.Color(b.colors[i % b.colors.length]));
    }
    this.bits.mesh.instanceColor!.needsUpdate = true;
  }

  /** Keep a point on the ground and out of the furniture. */
  allow(p: THREE.Vector3, radius: number, except: Item | null = null) {
    for (let n = 0; n < 3; n++) {
      for (const o of this.items) {
        if (o === except || o.def.roll || o.held) continue;
        const dx = p.x - o.root.position.x,
          dz = p.z - o.root.position.z,
          d = Math.hypot(dx, dz) || 1,
          need = o.def.r * o.size + radius;
        if (d < need) {
          p.x = o.root.position.x + (dx / d) * need;
          p.z = o.root.position.z + (dz / d) * need;
        }
      }
      const far = Math.hypot(p.x, p.z);
      if (far > WALK) {
        p.x *= WALK / far;
        p.z *= WALK / far;
      }
    }
    p.y = 0;
    return p;
  }

  update(dt: number, time: number, calm: boolean) {
    this.light(calm ? 1 : 1 - Math.exp(-3.2 * dt));
    this.stand.scale.setScalar(damp(this.stand.scale.x, 1, 7, dt));
    this.ground?.tick?.(dt, calm ? 2 : time, this.night);

    for (const it of this.items) {
      const at = it.root.position;
      it.wait -= dt;
      if (it.wait < 0) {
        it.popV += (150 * (1 - it.pop) - 21 * it.popV) * dt;
        it.pop = Math.max(0.001, it.pop + it.popV * dt);
      }
      const s = it.pop * it.size;
      it.root.scale.set(s * (2 - it.pop) ** 0.5, s, s * (2 - it.pop) ** 0.5);
      it.root.rotation.y = damp(it.root.rotation.y, it.turn, 10, dt);
      it.made.tick?.(dt, calm ? 0 : time);
      if (it.held) {
        at.x = damp(at.x, it.held.x, 16, dt);
        at.z = damp(at.z, it.held.z, 16, dt);
        at.y = damp(at.y, 0.42, 12, dt);
        continue;
      }
      if (at.y > 0 || it.v.y > 0) {
        it.v.y -= 15 * this.gravity * dt;
        at.y += it.v.y * dt;
        if (at.y <= 0) {
          at.y = 0;
          it.popV -= Math.min(4, -it.v.y * 0.7);
          it.v.y = it.def.roll ? -it.v.y * 0.55 : 0;
          if (it.v.y < 0.5) it.v.y = 0;
        }
      }
      if (it.def.roll) this.roll(it, it.def.roll, dt);
      else if (it.v.x || it.v.z) {
        it.v.x = it.v.z = 0;
      }
      // things don't stand inside each other, or over the edge
      const far = Math.hypot(at.x, at.z),
        edge = FLOOR - it.def.r * it.size * 0.75;
      if (far > edge) {
        at.x *= edge / far;
        at.z *= edge / far;
      }
      if (!it.def.roll)
        for (const o of this.items) {
          if (o === it || o.def.roll || o.held) continue;
          const dx = at.x - o.root.position.x,
            dz = at.z - o.root.position.z,
            d = Math.hypot(dx, dz) || 0.01,
            need = 0.7 * (it.def.r * it.size + o.def.r * o.size);
          if (d < need) {
            const k = Math.min(1, 6 * dt) * (need - d);
            at.x += (dx / d) * k;
            at.z += (dz / d) * k;
          }
        }
    }

    // the four strongest lamps get the four lights
    const lit = this.items
      .map((i) => ({ i, power: (i.made.light?.power() ?? 0) * i.pop }))
      .filter((l) => l.power > 0.05)
      .sort((a, b) => b.power - a.power);
    this.lamps.forEach((l, n) => {
      const on = lit[n];
      l.intensity = on ? on.power * (0.18 + 0.95 * this.night) : 0;
      if (!on) return;
      const { color, at } = on.i.made.light!;
      l.color.set(color);
      on.i.root.localToWorld(l.position.set(...at));
    });

    this.bits.list.forEach((p, i) => {
      if (p.life <= 0) return;
      p.life -= dt / 1.7;
      p.v.y -= 5.5 * this.gravity * dt;
      p.v.multiplyScalar(Math.exp(-0.9 * dt));
      p.p.addScaledVector(p.v, dt);
      if (p.p.y < 0.03 && Math.hypot(p.p.x, p.p.z) < FLOOR) {
        p.p.y = 0.03;
        p.v.set(0, 0, 0);
      }
      this.o.position.copy(p.p);
      this.o.rotation.set(p.spin + time * 4 * Math.min(1, p.v.length()), p.spin, 0);
      const k = p.size * Math.min(1, Math.max(0, p.life) * 4);
      this.o.scale.set(k, k * 0.45, k);
      this.o.updateMatrix();
      this.bits.mesh.setMatrixAt(i, this.o.matrix);
    });
    this.bits.mesh.instanceMatrix.needsUpdate = true;
  }

  /** A ball rolls, slows down, and bounces off the edge and the furniture. */
  private roll(it: Item, r0: number, dt: number) {
    const b = it.root.position,
      v = it.v,
      r = r0 * it.size,
      flat = Math.hypot(v.x, v.z);
    if (flat < 0.02) {
      v.x = v.z = 0;
      return;
    }
    b.x += v.x * dt;
    b.z += v.z * dt;
    const body = it.root.getObjectByName("roll")!,
      axis = new THREE.Vector3(v.z, 0, -v.x).normalize();
    body.rotateOnWorldAxis(axis, (flat * dt) / r);
    const drag = Math.exp(-(b.y > 0.02 ? 0.15 : 0.95) * dt);
    v.x *= drag;
    v.z *= drag;
    const bounce = (nx: number, nz: number) => {
      const into = v.x * nx + v.z * nz;
      if (into < 0) {
        v.x -= 1.75 * into * nx;
        v.z -= 1.75 * into * nz;
      }
    };
    const far = Math.hypot(b.x, b.z),
      edge = FLOOR - 0.25 - r;
    if (far > edge) {
      b.x *= edge / far;
      b.z *= edge / far;
      bounce(-b.x / edge, -b.z / edge);
    }
    for (const o of this.items) {
      if (o === it || o.held || b.y > 1.2) continue;
      const dx = b.x - o.root.position.x,
        dz = b.z - o.root.position.z,
        d = Math.hypot(dx, dz) || 1,
        need = o.def.r * o.size + r;
      if (d < need) {
        b.x = o.root.position.x + (dx / d) * need;
        b.z = o.root.position.z + (dz / d) * need;
        bounce(dx / d, dz / d);
      }
    }
  }
}

/** Give the graphics card its memory back. Materials are shared, so only the shapes go. */
function free(root: THREE.Object3D) {
  root.traverse((o) => {
    if (
      o instanceof THREE.Mesh &&
      !(o.geometry instanceof THREE.SphereGeometry && o.geometry.parameters.radius === 1)
    )
      o.geometry.dispose();
  });
}
