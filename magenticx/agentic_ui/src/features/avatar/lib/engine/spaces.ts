/**
 * The spaces: a ground to stand on, a sky by day and by night, something that moves in the air, and the
 * things that stand there at first. A new space is one more entry here.
 */
import * as THREE from "three";

import type { ItemKind } from "./items";
import {
  accent,
  accentPale,
  accentSoft,
  ball,
  box,
  cone,
  glow,
  group,
  lathe,
  plate,
  put,
  quiet,
  ring,
  skin,
  star,
  tube,
} from "./kit";
import { loose, settle } from "./settle";

export const FLOOR = 3.8; // the ground's radius
export type Time = "day" | "night";
export type Placed = { kind: ItemKind; x: number; z: number; turn?: number; size?: number };
/** The light of a space. `sky` runs from the top of the screen to the horizon behind the ground. */
export type Mood = {
  sky: [string, string];
  key: string;
  keyPower: number;
  fill: string;
  ground: string;
  fillPower: number;
  shine: number;
  stars: number;
};
export type Ground = {
  root: THREE.Group;
  tick?: (dt: number, time: number, night: number) => void;
};
export type SpaceId = "room" | "garden" | "beach" | "snow" | "space" | "sea" | "roof" | "study";
export type Space = {
  /** 1 on earth; less makes jumps higher and falls slower. */
  gravity: number;
  day: Mood;
  night: Mood;
  ground: () => Ground;
  layout: Placed[];
};

const TAU = Math.PI * 2;

function slab(
  root: THREE.Group,
  top: THREE.Material | string,
  side: THREE.Material | string,
  depth = 0.3,
) {
  const r = FLOOR,
    b = 0.09,
    edge: [number, number][] = [];
  for (let i = 0; i <= 8; i++)
    edge.push([
      r - b + b * Math.cos(((i / 8) * Math.PI) / 2),
      -b + b * Math.sin(((i / 8) * Math.PI) / 2),
    ]);
  put(root, lathe([[r + 0.001, -0.1], ...edge, [0, 0]], 120), top).castShadow = false;
  put(
    root,
    lathe(
      [
        [0, -depth],
        [r - 0.16, -depth],
        [r - 0.03, -depth + 0.12],
        [r, -0.1],
      ],
      120,
    ),
    side,
  ).castShadow = false;
}
const flat = (
  root: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: THREE.Material | string,
  x: number,
  y: number,
  z: number,
) => {
  const m = put(root, geo, mat, [x, y, z], 1, [-Math.PI / 2, 0, 0]);
  m.castShadow = false;
  return m;
};

/** Many small things in the air, drawn in one go: snow, fireflies, bubbles, butterflies' dots. */
function motes(
  root: THREE.Group,
  n: number,
  color: string,
  size: number,
  power: number,
  move: (o: THREE.Object3D, i: number, t: number) => void,
  opts: { night?: boolean; day?: boolean } = {},
) {
  const m = new THREE.InstancedMesh(
      new THREE.SphereGeometry(size, 10, 8),
      power ? glow(color, power) : skin(color),
      n,
    ),
    o = new THREE.Object3D();
  m.frustumCulled = false;
  root.add(m);
  return (t: number, night: number) => {
    const k = opts.night ? night : opts.day ? 1 - night : 1;
    m.visible = k > 0.02;
    if (!m.visible) return;
    for (let i = 0; i < n; i++) {
      o.scale.setScalar(k);
      move(o, i, t);
      o.updateMatrix();
      m.setMatrixAt(i, o.matrix);
    }
    m.instanceMatrix.needsUpdate = true;
  };
}
/** The same numbers every time, so a ground looks the same on every visit. */
const rnd = (i: number, k = 0) => {
  const x = Math.sin(i * 127.1 + k * 311.7) * 43758.5453;
  return x - Math.floor(x);
};

/** A curved wall behind the ground, with a window on the sky; `on` finds a spot to hang something. */
function backWall(root: THREE.Group, paint: THREE.Material, trim: THREE.Material) {
  const half = 0.98,
    turned = (pts: [number, number][]) =>
      new THREE.LatheGeometry(
        pts.map(([x, y]) => new THREE.Vector2(x, y)),
        80,
        Math.PI - half,
        half * 2,
      );
  put(
    root,
    turned([
      [3.62, 0],
      [3.62, 2.72],
      [3.66, 2.78],
      [3.74, 2.78],
      [3.78, 2.72],
      [3.78, 0],
    ]),
    paint,
  ).castShadow = false;
  put(
    root,
    turned([
      [3.62, 0],
      [3.58, 0],
      [3.58, 0.16],
      [3.62, 0.18],
    ]),
    trim,
  ).castShadow = false;
  const on = (angle: number, y: number) => {
    const g = group(root, [3.56 * Math.sin(angle), y, -3.56 * Math.cos(angle)]);
    g.rotation.y = -angle;
    return g;
  };
  const glass = glow("#9fd6ff", 0.6),
    sun = quiet("#b4d9f2"),
    dark = quiet("#1d2350"),
    win = on(0.06, 1.68);
  put(win, box(1.2, 1.3, 0.08, 0.03), "#ffffff");
  put(win, box(1.06, 1.16, 0.1, 0.01), glass).castShadow = false;
  const disc = loose(put(win, ball(), glow("#fff3cf", 1), [0.27, 0.32, 0.05], [0.1, 0.1, 0.012]));
  disc.castShadow = false;
  put(win, box(0.045, 1.16, 0.05, 0.015), "#ffffff", [0, 0, 0.07]);
  put(win, box(1.06, 0.045, 0.05, 0.015), "#ffffff", [0, 0.1, 0.07]);
  const window = (_dt: number, t: number, night: number) => {
    glass.color.lerpColors(sun, dark, night);
    glass.emissive.copy(glass.color);
    glass.emissiveIntensity = 0.5 - 0.2 * night;
    disc.position.y = 0.32 - 0.02 * Math.sin(t * 0.2);
  };
  return { on, window };
}

export const SPACES: Record<SpaceId, Space> = {
  room: {
    gravity: 1,
    // these two skies are mixed with the theme's colours by World.recolor()
    day: {
      sky: ["#ffffff", "#ffffff"],
      key: "#fff4e6",
      keyPower: 2.3,
      fill: "#ffffff",
      ground: "#d8d0ff",
      fillPower: 0.7,
      shine: 0.5,
      stars: 0,
    },
    night: {
      sky: ["#0b0a12", "#16131f"],
      key: "#cfd4ff",
      keyPower: 1.3,
      fill: "#a9a4d8",
      ground: "#3a2f5c",
      fillPower: 0.45,
      shine: 0.34,
      stars: 0.6,
    },
    ground: () => {
      const root = group();
      slab(root, accentPale, accentPale);
      put(root, tube(2.05, 2.07, 0.02, 96), accentSoft, [0, 0.004, 0]).castShadow = false;
      for (const [a, b] of [
        [1.8, 1.9],
        [1.62, 1.66],
      ])
        flat(root, new THREE.RingGeometry(a, b, 96), accent, 0, 0.0155, 0);
      const { on, window } = backWall(root, accentPale, accentSoft),
        frame = on(-0.32, 1.75);
      put(frame, box(0.72, 0.9, 0.06, 0.03), "#ffffff");
      put(frame, box(0.6, 0.78, 0.07, 0.02), accentSoft, [0, 0, 0.004]);
      put(frame, new THREE.TorusGeometry(0.15, 0.06, 12, 36, Math.PI), accent, [0, 0.04, 0.05]);
      for (const s of [-1, 1])
        put(frame, tube(0.06, 0.06, 0.15, 18), accent, [0.15 * s, -0.035, 0.05]);
      return { root, tick: window };
    },
    layout: [
      { kind: "sofa", x: -1.95, z: -1.75, turn: 0.62 },
      { kind: "lamp", x: -3.05, z: -0.45 },
      { kind: "plant", x: 2.75, z: -1.55 },
      { kind: "radio", x: 1.35, z: -2.55, turn: -0.35 },
      { kind: "pouf", x: 2.55, z: 0.55 },
      { kind: "ball", x: 1.2, z: 1.3 },
    ],
  },
  garden: {
    gravity: 1,
    day: {
      sky: ["#6fc3f7", "#dff4ff"],
      key: "#fff2d6",
      keyPower: 2.5,
      fill: "#dff1ff",
      ground: "#9fd08a",
      fillPower: 0.8,
      shine: 0.42,
      stars: 0,
    },
    night: {
      sky: ["#0d1638", "#33407a"],
      key: "#a9bcff",
      keyPower: 1.2,
      fill: "#7f92d6",
      ground: "#2f5a4a",
      fillPower: 0.55,
      shine: 0.25,
      stars: 1,
    },
    ground: () => {
      const root = group();
      slab(root, "#84c274", "#a87a58", 0.7);
      const tuft = new THREE.InstancedMesh(
          new THREE.ConeGeometry(0.03, 0.15, 5),
          skin("#74b867"),
          170,
        ),
        o = new THREE.Object3D();
      for (let i = 0; i < 170; i++) {
        const a = rnd(i) * TAU,
          r = Math.sqrt(rnd(i, 1)) * 3.6;
        o.position.set(r * Math.cos(a), 0.05, r * Math.sin(a));
        o.rotation.set((rnd(i, 2) - 0.5) * 0.7, 0, (rnd(i, 3) - 0.5) * 0.7);
        o.scale.setScalar(0.6 + 0.7 * rnd(i, 4));
        o.updateMatrix();
        tuft.setMatrixAt(i, o.matrix);
      }
      tuft.receiveShadow = true;
      root.add(tuft);
      for (let i = 0; i < 6; i++)
        put(
          root,
          ball(),
          "#cfc8bd",
          [-0.35 + 0.5 * Math.sin(i * 0.9), 0, 3.2 - i * 0.62],
          [0.3 - 0.015 * i, 0.03, 0.22],
        ).castShadow = false;
      for (let i = 0; i < 24; i++) {
        const a = rnd(i, 7) * TAU,
          r = 2.3 + 1.3 * rnd(i, 8);
        put(
          root,
          ball(),
          ["#ffffff", "#ffe27a", "#ffb0c8"][i % 3],
          [r * Math.cos(a), 0.05, r * Math.sin(a)],
          [0.05, 0.03, 0.05],
        );
      }
      const wings = [0, 1, 2].map((i) => {
        const b = group(root),
          c = ["#ff9ac0", "#ffd25e", "#8fb8ff"][i];
        const w = [-1, 1].map((s) => {
          const g = group(b);
          put(g, ball(), c, [0.085 * s, 0, -0.02], [0.085, 0.008, 0.07]);
          put(g, ball(), c, [0.06 * s, 0, 0.07], [0.055, 0.008, 0.05]);
          return { g, s };
        });
        put(b, ball(), "#4a3d44", [0, 0, 0], [0.014, 0.014, 0.07]);
        return { b, w, i };
      });
      const flies = motes(
        root,
        34,
        "#e8ff8a",
        0.028,
        2,
        (o, i, t) => {
          const a = rnd(i) * TAU + 0.25 * Math.sin(t * 0.3 + i),
            r = 1 + 2.7 * rnd(i, 1);
          o.position.set(
            r * Math.cos(a),
            0.5 + 1.8 * rnd(i, 2) + 0.2 * Math.sin(t * 0.8 + i * 2),
            r * Math.sin(a),
          );
          o.scale.multiplyScalar(0.35 + 0.65 * Math.max(0, Math.sin(t * 1.6 + i * 2.7)));
        },
        { night: true },
      );
      return {
        root,
        tick: (_dt, t, night) => {
          flies(t, night);
          for (const { b, w, i } of wings) {
            const a = t * (0.35 + 0.08 * i) + i * 2.1;
            b.visible = night < 0.6;
            b.position.set(
              2.5 * Math.cos(a),
              1.2 + 0.4 * Math.sin(t * 1.3 + i) + 0.25 * i,
              1.6 * Math.sin(a * 1.4),
            );
            b.rotation.y = -a + Math.PI;
            for (const { g, s } of w) g.rotation.z = s * (0.35 + 0.8 * Math.sin(t * 17 + i));
          }
        },
      };
    },
    layout: [
      { kind: "tree", x: -2.2, z: -2 },
      { kind: "fire", x: 1.75, z: -1.3 },
      { kind: "tree", x: 2.7, z: -2, size: 0.72 },
      { kind: "bench", x: -2.6, z: 0.15, turn: 1 },
      { kind: "flowers", x: 0.3, z: -2.9 },
      { kind: "flowers", x: -1.5, z: 1.9, size: 0.8 },
      { kind: "ball", x: 1.1, z: 1.5 },
    ],
  },
  beach: {
    gravity: 1,
    day: {
      sky: ["#3fb4ef", "#e8f8f4"],
      key: "#fff0cc",
      keyPower: 2.7,
      fill: "#e4f6ff",
      ground: "#f2d9a6",
      fillPower: 0.8,
      shine: 0.45,
      stars: 0,
    },
    night: {
      sky: ["#2a1f5c", "#ff9a7a"],
      key: "#ffb08a",
      keyPower: 1.7,
      fill: "#b79bdc",
      ground: "#8a5a6a",
      fillPower: 0.6,
      shine: 0.3,
      stars: 0.5,
    },
    ground: () => {
      const root = group(),
        water = new THREE.MeshPhysicalMaterial({
          color: "#39bfd6",
          roughness: 0.08,
          transparent: true,
          opacity: 0.82,
          clearcoat: 1,
        }),
        clock = { value: 0 },
        foam = new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true });
      put(
        root,
        lathe(
          [
            [3.9, -0.5],
            [3.7, -0.16],
            [3.1, -0.03],
            [2.2, 0],
            [0, 0],
          ],
          100,
        ),
        "#f3d9a4",
      ).castShadow = false;
      // the graphics card moves the water: height at each point, and the slope for its light
      water.onBeforeCompile = (s) => {
        s.uniforms.uClock = clock;
        s.vertexShader = s.vertexShader
          .replace("#include <common>", "#include <common>\nuniform float uClock;")
          .replace(
            "#include <beginnormal_vertex>",
            /* glsl */ `
            float far = length(position.xz), a = far * 3.4 - uClock * 1.4, b = position.x * 2.0 + uClock;
            float swell = 0.035 * sin(a) + 0.02 * sin(b), rise = min(1.0, (far - 3.0) * 1.4);
            vec2 slope = rise * (0.119 * cos(a) * position.xz / far + vec2(0.04 * cos(b), 0.0));
            slope += (rise < 1.0 ? 1.4 : 0.0) * swell * position.xz / far;
            vec3 objectNormal = normalize(vec3(-slope.x, 1.0, -slope.y));`,
          )
          .replace(
            "#include <begin_vertex>",
            "vec3 transformed = vec3(position.x, swell * rise, position.z);",
          );
      };
      const g = new THREE.RingGeometry(3.05, 5.9, 120, 14);
      g.rotateX(-Math.PI / 2);
      put(root, g, water, [0, -0.09, 0]).castShadow = false;
      const waves = [0, 1].map(() =>
        flat(root, new THREE.RingGeometry(0.985, 1, 120), foam.clone(), 0, -0.05, 0),
      );
      put(root, plate(star(5, 0.17, 0.075), 0.03, 0.03), "#ff8f6b", [1.7, 0.03, 2.2], 1, [
        -Math.PI / 2,
        0,
        0.4,
      ]);
      for (const [x, z, c] of [
        [-0.9, 2.5, "#ffd0dc"],
        [2.6, 0.9, "#fff1e2"],
      ] as const)
        put(
          root,
          new THREE.SphereGeometry(0.1, 20, 10, 0, TAU, 0, Math.PI / 2),
          c,
          [x, 0, z],
          [1, 0.6, 0.8],
        );
      const gulls = [0, 1, 2].map((i) => {
        const b = group(root);
        return {
          i,
          b,
          w: [-1, 1].map((s) => {
            const w = group(b);
            put(w, ball(), "#ffffff", [0.16 * s, 0, 0], [0.17, 0.012, 0.05]).castShadow = false;
            return { w, s };
          }),
        };
      });
      return {
        root,
        tick: (_dt, t) => {
          clock.value = t;
          waves.forEach((w, i) => {
            const k = (t / 6 + i / 2) % 1,
              r = 3.95 - 0.55 * Math.sin(k * Math.PI);
            w.scale.setScalar(r);
            (w.material as THREE.MeshBasicMaterial).opacity = 0.75 * Math.sin(k * Math.PI);
          });
          for (const { b, w, i } of gulls) {
            const a = t * 0.16 + i * 0.5;
            b.position.set(
              5.5 * Math.cos(a),
              3.5 + 0.3 * i + 0.15 * Math.sin(t + i),
              -4 + 2 * Math.sin(a),
            );
            b.rotation.y = -a;
            for (const { w: g2, s } of w) g2.rotation.z = s * (0.25 + 0.35 * Math.sin(t * 5 + i));
          }
        },
      };
    },
    layout: [
      { kind: "palm", x: -2.15, z: -1.7 },
      { kind: "umbrella", x: 2.5, z: -1.75 },
      { kind: "deckchair", x: 1.65, z: -1.35, turn: -0.35 },
      { kind: "beachball", x: 1.35, z: 1.45 },
    ],
  },
  snow: {
    gravity: 1,
    day: {
      sky: ["#9cc9ec", "#f3f8fd"],
      key: "#fff6e8",
      keyPower: 2.2,
      fill: "#e8f2ff",
      ground: "#c8dbf0",
      fillPower: 0.75,
      shine: 0.45,
      stars: 0,
    },
    night: {
      sky: ["#0a1238", "#3a4c8c"],
      key: "#a9c0ff",
      keyPower: 1.25,
      fill: "#8fa4e0",
      ground: "#5a6aa8",
      fillPower: 0.6,
      shine: 0.25,
      stars: 1,
    },
    ground: () => {
      const root = group();
      slab(root, "#f2f7fd", "#c3d6ea", 0.6);
      flat(
        root,
        new THREE.CircleGeometry(1.15, 56),
        new THREE.MeshPhysicalMaterial({ color: "#bfe2f5", roughness: 0.06, clearcoat: 1 }),
        0.4,
        0.012,
        1.7,
      ).scale.set(1.35, 0.72, 1);
      for (const [x, z, r] of [
        [-3, -1.2, 0.6],
        [3.1, -0.9, 0.5],
        [-2.7, 1.9, 0.45],
        [2.9, 1.7, 0.4],
      ])
        put(root, ball(), "#f7fbff", [x, -0.03, z], [r, r * 0.35, r * 0.8]).castShadow = false;
      const snow = motes(root, 240, "#ffffff", 0.03, 0.5, (o, i, t) => {
        const fall = (rnd(i, 2) + t * (0.055 + 0.035 * rnd(i, 3))) % 1;
        o.position.set(
          (rnd(i) - 0.5) * 11 + 0.3 * Math.sin(t * 0.7 + i),
          6 * (1 - fall),
          (rnd(i, 1) - 0.5) * 8,
        );
        o.scale.setScalar(0.5 + 0.8 * rnd(i, 4));
      });
      return { root, tick: (_dt, t, night) => snow(t, night) };
    },
    layout: [
      { kind: "pine", x: -2.3, z: -1.9 },
      { kind: "pine", x: 2.85, z: -1.55, size: 0.75 },
      { kind: "igloo", x: 1.1, z: -2.55, turn: -0.2 },
      { kind: "log", x: -2.6, z: 0.35, turn: 1.05 },
      { kind: "sled", x: 2.65, z: 0.75, turn: -0.5 },
      { kind: "snowball", x: 0.4, z: 1.75 },
    ],
  },
  space: {
    gravity: 0.28,
    day: {
      sky: ["#0a0820", "#3b2a7a"],
      key: "#fff3e0",
      keyPower: 2.5,
      fill: "#b3a5ff",
      ground: "#4a3c80",
      fillPower: 0.55,
      shine: 0.35,
      stars: 1,
    },
    night: {
      sky: ["#030208", "#1a1240"],
      key: "#b9b5ff",
      keyPower: 1.4,
      fill: "#8374d8",
      ground: "#2c2360",
      fillPower: 0.5,
      shine: 0.25,
      stars: 1,
    },
    ground: () => {
      const root = group(),
        moon = skin("#b9b3c9", 0.95),
        dark = skin("#9d96b0", 0.95),
        rim = skin("#cbc6d8", 0.95);
      put(
        root,
        lathe(
          [
            [0, -2.1],
            [1.4, -1.85],
            [2.7, -1.15],
            [3.5, -0.45],
            [3.8, -0.1],
            [3.74, -0.02],
            [3.6, 0],
            [0, 0],
          ],
          100,
        ),
        moon,
      ).castShadow = false;
      for (const [x, z, r] of [
        [-1.7, 1.6, 0.5],
        [2.1, 1.6, 0.38],
        [0.5, -2.7, 0.42],
        [-3, -0.4, 0.3],
        [3.1, -0.2, 0.26],
        [0.7, 2.9, 0.28],
      ]) {
        flat(root, new THREE.CircleGeometry(r, 40), dark, x, 0.006, z);
        put(root, ring(r, 0.06), rim, [x, 0.005, z], [1, 1, 0.7], [Math.PI / 2, 0, 0]).castShadow =
          false;
      }
      const far = group(root, [-5.2, 1.9, -9]),
        planet = group(far);
      far.rotation.z = 0.35;
      put(planet, ball(), glow("#ff9d7a", 0.28), [0, 0, 0], 1.35);
      for (const [y, h] of [
        [0.5, 0.14],
        [-0.1, 0.2],
        [-0.7, 0.12],
      ])
        put(
          planet,
          tube(
            Math.sqrt(1.83 - (y + h / 2) ** 2) + 0.004,
            Math.sqrt(1.83 - (y - h / 2) ** 2) + 0.004,
            h,
            56,
          ),
          glow("#ffc79a", 0.28),
          [0, y, 0],
        );
      const halo = put(
        far,
        new THREE.RingGeometry(1.75, 2.6, 90),
        new THREE.MeshBasicMaterial({
          color: "#ffd9b0",
          transparent: true,
          opacity: 0.5,
          side: THREE.DoubleSide,
        }),
        [0, 0, 0],
        1,
        [-1.25, 0, 0],
      );
      halo.castShadow = halo.receiveShadow = false;
      const earth = group(root, [4.2, 2.6, -11]);
      put(earth, ball(), glow("#4aa8ff", 0.35), [0, 0, 0], 0.72);
      for (const [x, y, z, r] of [
        [-0.3, 0.2, 0.55, 0.3],
        [0.35, -0.2, 0.52, 0.26],
        [0.1, 0.52, 0.42, 0.2],
      ])
        put(earth, ball(), glow("#7ddc8a", 0.3), [x, y, z], [r, r * 0.8, 0.12]);
      return {
        root,
        tick: (_dt, t) => {
          planet.rotation.y = t * 0.1;
          earth.rotation.y = 0.5 * Math.sin(t * 0.12);
          far.position.y = 1.9 + 0.1 * Math.sin(t * 0.4);
        },
      };
    },
    layout: [
      { kind: "rocket", x: -2.2, z: -1.6 },
      { kind: "crystal", x: 2.35, z: -1.75 },
      { kind: "telescope", x: 2.6, z: 0.3, turn: 2.6 },
      { kind: "flag", x: -2.75, z: 0.75 },
      { kind: "crystal", x: -0.7, z: -2.9, size: 0.7 },
      { kind: "ball", x: 1, z: 1.7 },
    ],
  },
  sea: {
    gravity: 0.4,
    day: {
      sky: ["#46c6e8", "#0f6fa8"],
      key: "#dcfbff",
      keyPower: 2,
      fill: "#a5ecff",
      ground: "#2f8fa8",
      fillPower: 0.95,
      shine: 0.4,
      stars: 0,
    },
    night: {
      sky: ["#0c3a66", "#04132e"],
      key: "#8fd0ff",
      keyPower: 1.1,
      fill: "#4a8fd0",
      ground: "#1a4a6a",
      fillPower: 0.6,
      shine: 0.25,
      stars: 0,
    },
    ground: () => {
      const root = group();
      slab(root, "#ecdcae", "#c9b184", 0.6);
      for (let i = 0; i < 14; i++) {
        const a = rnd(i) * TAU,
          r = 2.6 + rnd(i, 1);
        put(
          root,
          ball(),
          i % 2 ? "#b9ab8c" : "#8fa3a8",
          [r * Math.cos(a), 0.02, r * Math.sin(a)],
          [0.1 + 0.1 * rnd(i, 2), 0.09, 0.12],
        );
      }
      put(root, plate(star(5, 0.2, 0.09), 0.03, 0.035), "#ff9a6b", [-1.2, 0.04, 2.3], 1, [
        -Math.PI / 2,
        0,
        0.2,
      ]);
      const bubbles = motes(root, 60, "#dff8ff", 0.05, 0.35, (o, i, t) => {
        const up = (rnd(i, 2) + t * (0.05 + 0.05 * rnd(i, 3))) % 1;
        o.position.set(
          (rnd(i) - 0.5) * 9 + 0.15 * Math.sin(t * 2 + i),
          6 * up,
          (rnd(i, 1) - 0.5) * 6 - 0.8,
        );
        o.scale.setScalar(0.4 + rnd(i, 4));
      });
      const fish = Array.from({ length: 9 }, (_, i) => {
        const f = group(root),
          c = ["#ffb13d", "#ff7d8e", "#ffe27a"][i % 3];
        put(f, ball(), c, [0, 0, 0], [0.17, 0.11, 0.06]);
        put(f, ball(), "#ffffff", [0.03, 0, 0], [0.03, 0.108, 0.063]);
        const tail = group(f, [-0.15, 0, 0]);
        put(tail, cone(0.09, 0.14, 4), c, [-0.05, 0, 0], [1, 1, 0.25], [0, 0, -Math.PI / 2]);
        for (const s of [-1, 1]) put(f, ball(), "#16161f", [0.1, 0.025, 0.048 * s], 0.018);
        return { f, tail, i };
      });
      return {
        root,
        tick: (_dt, t, night) => {
          bubbles(t, night);
          for (const { f, tail, i } of fish) {
            const w = i % 2 ? 1 : -1,
              a = w * t * (0.2 + 0.03 * (i % 4)) + i * 0.7,
              r = 3.4 + 0.35 * (i % 5);
            f.position.set(
              r * Math.cos(a),
              1.3 + 0.32 * (i % 6) + 0.12 * Math.sin(t + i),
              -2.1 + 1.7 * Math.sin(a),
            );
            f.rotation.y = -a - (w * Math.PI) / 2;
            tail.rotation.y = 0.5 * Math.sin(t * 9 + i);
          }
        },
      };
    },
    layout: [
      { kind: "coral", x: -2.3, z: -1.8, size: 1.25 },
      { kind: "seaweed", x: -3, z: -0.4, size: 1.2 },
      { kind: "seaweed", x: 2.9, z: -1.2, size: 1.3 },
      { kind: "shell", x: -2.3, z: 0.9, turn: 0.6 },
      { kind: "chest", x: 1.6, z: -2.1, turn: -0.4 },
      { kind: "coral", x: 0, z: -3, size: 0.8 },
      { kind: "beachball", x: 1.5, z: 1.4 },
    ],
  },
  roof: {
    gravity: 1,
    day: {
      sky: ["#7a7fd6", "#ffd0a8"],
      key: "#ffe0b8",
      keyPower: 2.2,
      fill: "#ffe3d2",
      ground: "#9a86b8",
      fillPower: 0.75,
      shine: 0.42,
      stars: 0,
    },
    night: {
      sky: ["#0b0b26", "#4a2f7a"],
      key: "#b3a8ff",
      keyPower: 1.2,
      fill: "#8a78d8",
      ground: "#3f2f66",
      fillPower: 0.5,
      shine: 0.28,
      stars: 0.8,
    },
    ground: () => {
      const root = group(),
        panes = glow("#ffd894", 1),
        wall = [skin("#5a5484"), skin("#6a6296"), skin("#4e4976")];
      slab(root, "#b8a9a4", "#8f7f86", 1.1);
      for (let i = -4; i <= 4; i++)
        for (const turn of [0, 1]) {
          const w = 2 * Math.sqrt(Math.max(0, 3.6 ** 2 - (i * 0.85) ** 2));
          if (w > 0.5) {
            const m = put(
              root,
              box(0.018, 0.004, w, 0.001),
              "#a29290",
              turn ? [0, 0.002, i * 0.85] : [i * 0.85, 0.002, 0],
              1,
              [0, (turn * Math.PI) / 2, 0],
            );
            m.castShadow = false;
          }
        }
      put(
        root,
        new THREE.LatheGeometry(
          [
            [3.5, 0],
            [3.5, 0.34],
            [3.48, 0.36],
            [3.48, 0.42],
            [3.78, 0.42],
            [3.78, 0.36],
            [3.74, 0.34],
            [3.74, 0],
          ].map(([x, y]) => new THREE.Vector2(x, y)),
          90,
          Math.PI - 1.2,
          2.4,
        ),
        "#cbbdb8",
      );
      const spots: THREE.Matrix4[] = [],
        o = new THREE.Object3D();
      for (let i = 0; i < 17; i++) {
        const a = (i / 16 - 0.5) * 2.5,
          far = 9 + 3 * rnd(i, 1),
          h = 2.6 + 3.6 * rnd(i, 2),
          w = 1.1 + 0.8 * rnd(i, 3),
          g = group(root, [far * Math.sin(a), -2.6, -far * Math.cos(a)]);
        g.rotation.y = -a;
        put(g, box(w, h, w, 0.06), wall[i % 3], [0, h / 2, 0]).castShadow = false;
        if (i % 3 === 0) put(g, tube(0.02, 0.02, 0.7, 8), wall[1], [0, h + 0.35, 0]);
        for (let y = 0.4; y < h - 0.3; y += 0.36)
          for (let k = 0; k < 4; k++)
            if (rnd(i * 50 + k, y) > 0.45) {
              o.position
                .set(-w * 0.36 + (k * w * 0.72) / 3, y, w / 2 + 0.006)
                .applyEuler(g.rotation)
                .add(g.position);
              o.rotation.copy(g.rotation);
              o.updateMatrix();
              spots.push(o.matrix.clone());
            }
      }
      const lights = new THREE.InstancedMesh(
        new THREE.PlaneGeometry(0.13, 0.19),
        panes,
        spots.length,
      );
      spots.forEach((m, i) => lights.setMatrixAt(i, m));
      root.add(lights);
      return {
        root,
        tick: (_dt, _t, night) => {
          panes.emissiveIntensity = 0.25 + 1.1 * night;
        },
      };
    },
    layout: [
      { kind: "neon", x: 2, z: -2.35, turn: -0.5 },
      { kind: "bulbs", x: -0.9, z: -2.75, turn: 0.15 },
      { kind: "telescope", x: 2.95, z: 0.1, turn: 2.6 },
      { kind: "sofa", x: -2.4, z: -0.9, turn: 0.95 },
      { kind: "plant", x: -3, z: 0.95, size: 0.85 },
      { kind: "radio", x: 0.9, z: -2.4 },
      { kind: "ball", x: 1.2, z: 1.4 },
    ],
  },
  study: {
    gravity: 1,
    day: {
      sky: ["#e9e4dc", "#cfc6b9"],
      key: "#fff1de",
      keyPower: 2.1,
      fill: "#fff8ef",
      ground: "#b79c80",
      fillPower: 0.65,
      shine: 0.42,
      stars: 0,
    },
    night: {
      sky: ["#15141a", "#2a2529"],
      key: "#ffd9ae",
      keyPower: 1.1,
      fill: "#a89ca6",
      ground: "#4a3a30",
      fillPower: 0.42,
      shine: 0.28,
      stars: 0,
    },
    ground: () => {
      const root = group();
      slab(root, "#8a6248", "#5f4130");
      for (let i = -9; i <= 9; i++) {
        const x = i * 0.4,
          w = 2 * Math.sqrt(Math.max(0, 3.7 ** 2 - x * x));
        if (w > 0.4)
          put(root, box(0.014, 0.004, w, 0.001), "#6d4b36", [x, 0.002, 0]).castShadow = false;
      }
      put(root, tube(1.75, 1.76, 0.016, 96), "#8d8478", [0, 0.006, 0.35]).castShadow = false;
      flat(root, new THREE.RingGeometry(1.56, 1.6, 96), "#c9bda9", 0, 0.0155, 0.35);
      const { window } = backWall(root, skin("#3f5257"), skin("#33434a"));
      return { root, tick: window };
    },
    layout: [
      { kind: "shelf", x: -1.75, z: -2.5, turn: 0.6 },
      { kind: "desk", x: 1.55, z: -2.05, turn: -0.5 },
      { kind: "armchair", x: -2.45, z: 0.1, turn: 0.95 },
      { kind: "lamp", x: -3, z: -1.25 },
      { kind: "plant", x: 3, z: -0.75 },
    ],
  },
};
/** The spaces to choose from, in the menu's order. */
export const SPACE_IDS = Object.keys(SPACES) as SpaceId[];

/** The ground of a space, ready to stand on. */
export function groundOf(id: SpaceId): Ground {
  const ground = SPACES[id].ground();
  settle(ground.root);
  return ground;
}
