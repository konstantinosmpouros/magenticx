/**
 * The signs around a character, the Companion's own in 3D: sound arcs, thoughts, z's, a waking signal
 * and a mic-off sign. Only signs that tell you something. They always face the viewer, and stand
 * beside the body: closer in, the tips and the fur of some shapes would cover them.
 */
import * as THREE from "three";

import type { AvatarState } from "./poses";

export type EffectColors = {
  main: THREE.Color;
  gold: THREE.Color;
  cool: THREE.Color;
  cloud: THREE.Color;
  alert: THREE.Color;
};

/** The signs' own colours, the same in every theme; the main one is the theme's primary. */
export const effectColors = (main: THREE.Color): EffectColors => ({
  main,
  gold: new THREE.Color("#ffc94d"),
  cool: new THREE.Color("#5ed3f5"),
  alert: new THREE.Color("#ff5f7a"),
  cloud: new THREE.Color("#c3c9da"),
});

const wave = (t: number, cycles: number, phase = 0) =>
  Math.sin(2 * Math.PI * ((cycles * t) / 4 + phase));

export class Effects {
  readonly group = new THREE.Group();
  private sets = new Map<
    AvatarState,
    { root: THREE.Group; k: number; play: (t: number, level: number) => void }
  >();
  private paints: Record<keyof EffectColors, THREE.MeshStandardMaterial>;

  constructor(
    private reach: number,
    colors: EffectColors,
  ) {
    const paint = (c: THREE.Color, glow = 0.7) =>
      new THREE.MeshStandardMaterial({
        color: c,
        emissive: c,
        emissiveIntensity: glow,
        roughness: 0.45,
      });
    this.paints = {
      main: paint(colors.main),
      gold: paint(colors.gold, 0.8),
      cool: paint(colors.cool, 0.6),
      cloud: paint(colors.cloud, 0.25),
      alert: paint(colors.alert),
    };
    this.listening();
    this.thinking();
    this.sleeping();
    this.waking();
    this.muted();
  }

  recolor(colors: EffectColors) {
    for (const k of Object.keys(colors) as (keyof EffectColors)[]) {
      this.paints[k].color.copy(colors[k]);
      this.paints[k].emissive.copy(colors[k]);
    }
  }

  update(state: AvatarState, time: number, level: number, dt: number, camera: THREE.Camera) {
    const g = this.group;
    g.rotation.y = Math.atan2(camera.position.x - g.position.x, camera.position.z - g.position.z);
    for (const [name, set] of this.sets) {
      set.k = THREE.MathUtils.damp(set.k, name === state ? 1 : 0, 11, dt);
      set.root.visible = set.k > 0.01;
      if (!set.root.visible) continue;
      set.play(time, level);
      set.root.scale.setScalar(0.52 + 0.28 * set.k);
      for (const o of set.root.children) o.scale.multiplyScalar(set.k);
    }
  }

  private set(
    state: AvatarState,
    build: (root: THREE.Group) => (t: number, level: number) => void,
  ) {
    const root = new THREE.Group();
    this.group.add(root);
    this.sets.set(state, { root, k: 0, play: build(root) });
  }
  private mesh(
    root: THREE.Object3D,
    geo: THREE.BufferGeometry,
    paint: keyof EffectColors,
    x = 0,
    y = 0,
    z = 0,
  ) {
    const m = new THREE.Mesh(geo, this.paints[paint]);
    m.position.set(x, y, z);
    root.add(m);
    return m;
  }

  private listening() {
    this.set("listening", (root) => {
      const arcs = [-1, 1].flatMap((s) =>
        [0, 1].map((k) => {
          const r = k ? 0.34 : 0.21,
            half = 0.72;
          const geo = new THREE.TorusGeometry(r, 0.022, 10, 28, half * 2);
          geo.rotateZ(s > 0 ? -half : Math.PI - half);
          return { m: this.mesh(root, geo, "main", s * (this.reach - 0.12), 0.05), k };
        }),
      );
      return (t, level) =>
        arcs.forEach(({ m, k }) =>
          m.scale.setScalar(0.8 + 0.12 * wave(t, 4, -0.22 * k) + 0.45 * level),
        );
    });
  }

  private thinking() {
    this.set("thinking", (root) => {
      const dots = [
        [0.9, 0.74, 0.05],
        [1.03, 0.87, 0.075],
        [1.2, 1.03, 0.11],
      ].map(([x, y, r]) =>
        this.mesh(root, new THREE.SphereGeometry(r, 24, 18), "main", x * this.reach, y),
      );
      return (t) =>
        dots.forEach((m, k) => {
          const p = (t / 1.8) % 1,
            on =
              Math.min(1, Math.max(0, (p - 0.12 * k) / 0.12)) *
              Math.min(1, Math.max(0, (0.96 - p) / 0.1));
          m.scale.setScalar(Math.max(0.001, on));
        });
    });
  }

  private sleeping() {
    this.set("sleeping", (root) => {
      const zs = [0, 1, 2].map((k) => ({ m: this.mesh(root, letterZ(), "main"), k }));
      return (t) =>
        zs.forEach(({ m, k }) => {
          const p = (t / 3.6 + k / 3) % 1;
          m.position.set(0.5 * this.reach + 0.5 * p + 0.06 * Math.sin(p * 9), 0.5 + 0.85 * p, 0.1);
          m.rotation.z = 0.18 * Math.sin(p * 7);
          m.scale.setScalar(
            Math.max(0.001, (0.35 + 0.65 * p) * Math.min(1, p * 6) * Math.min(1, (1 - p) * 4)),
          );
        });
    });
  }

  private waking() {
    this.set("waking", (root) => {
      const dot = this.mesh(root, new THREE.SphereGeometry(0.045, 20, 16), "main", 0, 0.86);
      const arcs = [0.15, 0.27, 0.39].map((r) => {
        const geo = new THREE.TorusGeometry(r, 0.022, 10, 28, 1.5);
        geo.rotateZ(Math.PI / 2 - 0.75);
        return this.mesh(root, geo, "main", 0, 0.86);
      });
      return (t) =>
        [dot, ...arcs].forEach((m, k) => {
          const p = (t / 1.6) % 1;
          m.scale.setScalar(
            p > k * 0.2
              ? Math.min(1, (p - k * 0.2) / 0.08) * Math.min(1, Math.max(0.001, (1 - p) / 0.1))
              : 0.001,
          );
        });
    });
  }

  private muted() {
    this.set("muted", (root) => {
      const mic = new THREE.Group();
      mic.position.set(1.3 * this.reach, 1.04, 0.1);
      root.add(mic);
      this.mesh(mic, new THREE.CapsuleGeometry(0.06, 0.1, 8, 16), "alert", 0, 0.05);
      const cup = new THREE.TorusGeometry(0.115, 0.017, 8, 24, Math.PI);
      cup.rotateZ(Math.PI);
      this.mesh(mic, cup, "alert", 0, 0.02);
      this.mesh(mic, new THREE.CapsuleGeometry(0.017, 0.05, 6, 10), "alert", 0, -0.13);
      const slash = this.mesh(
        mic,
        new THREE.CapsuleGeometry(0.02, 0.38, 6, 10),
        "alert",
        0,
        0,
        0.09,
      );
      slash.rotation.z = 0.68;
      return (t) => mic.scale.setScalar(1.15 + 0.05 * wave(t, 2));
    });
  }
}

function letterZ() {
  const s = new THREE.Shape();
  for (const [i, [x, y]] of [
    [-1, 1],
    [1, 1],
    [1, 0.62],
    [-0.38, -0.62],
    [1, -0.62],
    [1, -1],
    [-1, -1],
    [-1, -0.62],
    [0.38, 0.62],
    [-1, 0.62],
  ].entries())
    if (i) s.lineTo(x * 0.1, y * 0.12);
    else s.moveTo(x * 0.1, y * 0.12);
  s.closePath();
  const g = new THREE.ExtrudeGeometry(s, {
    depth: 0.02,
    bevelSize: 0.012,
    bevelThickness: 0.012,
    bevelSegments: 3,
  });
  g.center();
  return g;
}
