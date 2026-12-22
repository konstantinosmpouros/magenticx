/**
 * Everything that can stand in a space. An item is built once, may react to a tap, may move by itself,
 * and says what the character can do with it. Adding one here puts it in the decorating tray too.
 */
import * as THREE from "three";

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
  pill,
  plate,
  put,
  ring,
  rod,
  skin,
  star,
  tube,
} from "./kit";
import { loose, settle } from "./settle";

/** What a tap makes the character do. */
export type Draw = "sit" | "kick" | "dance" | "cheer" | "startle" | "look" | "warm";
export type Burst = { colors: string[]; count: number; y: number; force: number };

export type Made = {
  root: THREE.Group;
  /** Returns true/false for things that switch on and off. */
  tap?: () => void;
  tick?: (dt: number, time: number) => void;
  /** A lamp's light: read every frame, so it can flicker or be off (power 0). */
  light?: { color: string; at: [number, number, number]; power: () => number };
  burst?: Burst;
  on?: () => boolean;
};
export type ItemDef = {
  /** Radius on the floor, for bumping into. */
  r: number;
  draw: Draw;
  /** Height of the seat, for things to sit on. */
  seat?: number;
  /** Radius of a ball: it rolls and can be thrown. */
  roll?: number;
  make: () => Made;
};

const damp = THREE.MathUtils.damp;
const TAU = Math.PI * 2;

/** A switch that eases between 0 and 1. */
function toggle(on: boolean) {
  const s = {
    on,
    k: on ? 1 : 0,
    flip: () => {
      s.on = !s.on;
    },
    tick: (dt: number, speed = 7) => (s.k = damp(s.k, s.on ? 1 : 0, speed, dt)),
  };
  return s;
}
/** A shake that dies out: tap it, then read `at(time)`. */
function shaker(freq = 17, decay = 3.2) {
  const s = {
    left: 0,
    start: () => {
      s.left = 1;
    },
    tick: (dt: number, time: number) => {
      s.left = Math.max(0, s.left - s.left * decay * dt - 0.02 * dt);
      return s.left * Math.sin(time * freq);
    },
  };
  return s;
}

const rolling = (r: number, make: (root: THREE.Group) => void): ItemDef => ({
  r: r * 0.9,
  draw: "kick",
  roll: r,
  make: () => {
    const root = group(),
      body = group(root, [0, r, 0]);
    body.name = "roll";
    make(body);
    return { root };
  },
});

export const ITEMS = {
  // -- the room
  pouf: {
    r: 0.72,
    draw: "sit",
    seat: 0.42,
    make: () => {
      const root = group(),
        pts: [number, number][] = [[0, 0]];
      for (let i = 0; i <= 24; i++) {
        const a = -Math.PI / 2 + (i / 24) * Math.PI;
        pts.push([0.52 + 0.2 * Math.cos(a), 0.22 + 0.22 * Math.sin(a)]);
      }
      pts.push([0, 0.41]);
      put(root, lathe(pts, 64), accent);
      put(root, ball(), accentPale, [0, 0.415, 0], [0.05, 0.025, 0.05]);
      return { root };
    },
  },
  sofa: {
    r: 0.95,
    draw: "sit",
    seat: 0.52,
    make: () => {
      const root = group();
      put(root, box(1.95, 0.3, 0.95, 0.12), accent, [0, 0.27, 0]);
      put(root, box(1.95, 0.85, 0.28, 0.13), accent, [0, 0.62, -0.42]);
      for (const s of [-1, 1]) {
        put(root, box(0.26, 0.6, 0.95, 0.12), accent, [0.98 * s, 0.42, 0]);
        put(root, box(0.84, 0.2, 0.74, 0.09), accentSoft, [0.43 * s, 0.45, 0.06]);
        put(root, pill(0.035, 0.08), "#c49a6c", [0.8 * s, 0.07, 0.34]);
        put(root, pill(0.035, 0.08), "#c49a6c", [0.8 * s, 0.07, -0.34]);
      }
      put(root, box(0.42, 0.42, 0.14, 0.08), "#ffd27a", [0.66, 0.7, -0.2], 1, [-0.25, -0.2, 0.2]);
      return { root };
    },
  },
  lamp: {
    r: 0.32,
    draw: "cheer",
    make: () => {
      const root = group(),
        lit = toggle(true),
        shade = glow("#ffe9c4", 0.7),
        bulb = glow("#fff3d9", 2);
      shade.side = THREE.DoubleSide;
      put(root, tube(0.25, 0.27, 0.05), skin("#8d8796", 0.35), [0, 0.025, 0]);
      put(root, tube(0.018, 0.018, 2.05, 16), skin("#8d8796", 0.35), [0, 1.05, 0]);
      put(
        root,
        lathe([
          [0.16, 0.36],
          [0.17, 0.37],
          [0.34, 0.01],
          [0.33, 0],
        ]),
        shade,
        [0, 1.95, 0],
      );
      put(root, ball(), bulb, [0, 2.06, 0], 0.1).castShadow = false;
      const cord = put(root, pill(0.02, 0.02), "#ffd27a", [0.2, 1.78, 0]);
      let pull = 0;
      return {
        root,
        tap: () => {
          lit.flip();
          pull = 1;
        },
        on: () => lit.on,
        tick: (dt) => {
          lit.tick(dt, 14);
          pull = damp(pull, 0, 8, dt);
          cord.position.y = 1.78 - 0.1 * pull;
          shade.emissiveIntensity = 0.03 + 0.72 * lit.k;
          bulb.emissiveIntensity = 2.2 * lit.k;
        },
        light: { color: "#ffc98a", at: [0, 1.85, 0.1], power: () => 8 * lit.k },
      };
    },
  },
  plant: {
    r: 0.4,
    draw: "look",
    make: () => {
      const root = group(),
        shake = shaker(14, 2.4),
        leaves: THREE.Mesh[] = [];
      put(
        root,
        lathe([
          [0, 0],
          [0.2, 0],
          [0.23, 0.03],
          [0.29, 0.42],
          [0.3, 0.46],
          [0.26, 0.46],
          [0.25, 0.4],
          [0, 0.4],
        ]),
        "#f3efe8",
      );
      const leaf = new THREE.SphereGeometry(1, 24, 18);
      leaf.translate(0, 1, 0);
      for (let i = 0; i < 9; i++) {
        const tall = i < 3 ? 1.02 - i * 0.12 : 0.76 - (i % 3) * 0.09,
          lean = i < 3 ? 0.14 + 0.07 * i : 0.5 + 0.13 * (i % 3),
          arm = group(root, [0, 0.38, 0]);
        arm.rotation.y = i * 2.4;
        const l = put(
          arm,
          leaf,
          i % 2 ? "#4fae7d" : "#43a06f",
          [0, 0, 0],
          [0.115, tall * 0.5, 0.03],
          [lean, 0, 0],
        );
        l.userData.lean = lean;
        leaves.push(l);
      }
      return {
        root,
        tap: shake.start,
        burst: { colors: ["#4fae7d", "#8fd6a8"], count: 7, y: 0.9, force: 1.3 },
        tick: (dt, t) => {
          const s = shake.tick(dt, t);
          leaves.forEach((l, i) => {
            l.rotation.x =
              l.userData.lean + 0.025 * Math.sin(t * 1.1 + i * 1.7) + 0.22 * s * (i % 2 ? 1 : -1);
          });
        },
      };
    },
  },
  radio: {
    r: 0.42,
    draw: "dance",
    make: () => {
      const root = group(),
        play = toggle(false),
        dial = glow("#ffd27a", 0.2);
      for (const s of [-1, 1])
        put(root, pill(0.025, 0.42), "#b98a5e", [0.24 * s, 0.24, 0], 1, [0, 0, 0.12 * s]);
      const body = group(root, [0, 0.72, 0]);
      put(body, box(0.8, 0.5, 0.32, 0.12), "#e8705f");
      const cones = [-1, 1].map((s) => {
        put(body, tube(0.15, 0.15, 0.03), "#fbf3e6", [0.2 * s, -0.03, 0.155], 1, [
          Math.PI / 2,
          0,
          0,
        ]);
        return loose(put(body, ball(), "#4a3d44", [0.2 * s, -0.03, 0.165], [0.09, 0.09, 0.03]));
      });
      put(body, box(0.3, 0.05, 0.03, 0.02), dial, [0, 0.17, 0.16]);
      put(body, pill(0.012, 0.42), "#a8a3b0", [0.3, 0.44, -0.05], 1, [0, 0, -0.45]);
      return {
        root,
        tap: play.flip,
        on: () => play.on,
        tick: (dt, t) => {
          play.tick(dt);
          const beat = Math.pow(Math.max(0, Math.sin(t * 2 * TAU * 0.5)), 3) * play.k;
          body.scale.set(1 + 0.05 * beat, 1 - 0.05 * beat, 1 + 0.05 * beat);
          body.rotation.z = 0.05 * Math.sin(t * TAU * 0.5) * play.k;
          cones.forEach((c) => c.scale.setScalar(0.09 + 0.03 * beat));
          dial.emissiveIntensity = 0.15 + 1.3 * play.k;
        },
      };
    },
  },
  ball: rolling(0.2, (b) => {
    put(b, ball(), skin("#ffc14d", 0.4), [0, 0, 0], 0.2);
    put(b, ring(0.193, 0.022), "#ffffff", [0, 0, 0], 1, [Math.PI / 2, 0, 0]);
    put(b, ball(), "#ffffff", [0, 0.158, 0], [0.06, 0.045, 0.06]);
  }),
  // -- the garden
  bench: {
    r: 0.85,
    draw: "sit",
    seat: 0.5,
    make: () => {
      const root = group();
      for (const x of [-0.75, 0.75]) {
        put(root, box(0.07, 0.46, 0.55, 0.02), "#3a3a42", [x, 0.23, 0]);
        put(root, box(0.07, 0.6, 0.06, 0.02), "#3a3a42", [x, 0.72, -0.28], 1, [-0.18, 0, 0]);
      }
      for (let i = 0; i < 4; i++)
        put(root, box(1.8, 0.05, 0.13, 0.015), "#96684a", [0, 0.475, 0.22 - i * 0.15]);
      for (let i = 0; i < 3; i++)
        put(
          root,
          box(1.8, 0.12, 0.04, 0.015),
          "#96684a",
          [0, 0.64 + i * 0.16, -0.27 - i * 0.03],
          1,
          [-0.18, 0, 0],
        );
      return { root };
    },
  },
  tree: {
    r: 0.42,
    draw: "look",
    make: () => {
      const root = group(),
        top = group(root, [0, 1.15, 0]),
        shake = shaker(15, 2.2);
      put(root, rod(0.13, [0, 0, 0], [0.05, 0.6, 0.02], [-0.02, 1.3, 0]), "#9a6b4a");
      put(root, cone(0.24, 0.3), "#9a6b4a", [0, 0.12, 0]);
      for (const [x, y, z, r, c] of [
        [0, 0.75, 0, 0.72, 0],
        [-0.5, 0.42, 0.12, 0.5, 1],
        [0.52, 0.45, 0.05, 0.52, 1],
        [0.1, 0.4, 0.46, 0.45, 2],
        [-0.05, 0.38, -0.42, 0.46, 1],
      ])
        put(
          top,
          new THREE.IcosahedronGeometry(1, 5),
          ["#5fb874", "#53a968", "#74c884"][c],
          [x, y, z],
          [r, r * 0.88, r],
        );
      for (const [x, y, z] of [
        [-0.45, 0.5, 0.58],
        [0.3, 0.62, 0.72],
        [0.72, 0.4, 0.42],
        [-0.1, 0.95, 0.66],
        [0.12, 0.25, 0.86],
      ])
        put(top, ball(), skin("#f0594e", 0.35), [x, y, z], 0.085);
      return {
        root,
        tap: shake.start,
        burst: { colors: ["#74c884", "#5fb874", "#f0594e"], count: 9, y: 1.9, force: 1.2 },
        tick: (dt, t) => {
          const s = shake.tick(dt, t);
          top.rotation.z = 0.015 * Math.sin(t * 0.9) + 0.09 * s;
        },
      };
    },
  },
  fire: {
    r: 0.52,
    draw: "warm",
    make: () => {
      const root = group(),
        lit = toggle(true),
        flames: THREE.Mesh[] = [],
        embers = glow("#ff7a3c", 1);
      for (let i = 0; i < 9; i++) {
        const a = (i / 9) * TAU;
        put(
          root,
          ball(),
          i % 2 ? "#a7a3ad" : "#918c99",
          [0.42 * Math.cos(a), 0.07, 0.42 * Math.sin(a)],
          [0.13, 0.1, 0.12],
        );
      }
      for (let i = 0; i < 4; i++)
        put(root, pill(0.055, 0.42), "#8a5a3c", [0, 0.14, 0], 1, [
          Math.PI / 2 - 0.3,
          0,
          i * (Math.PI / 4),
        ]).rotation.order = "ZYX";
      put(root, ball(), embers, [0, 0.07, 0], [0.24, 0.05, 0.24]).castShadow = false;
      for (const [c, r, h, x, z] of [
        ["#ff5a14", 0.2, 0.72, 0, 0],
        ["#ff9417", 0.13, 0.5, 0.1, 0.07],
        ["#ff7a12", 0.13, 0.46, -0.11, 0.04],
        ["#ffcf3d", 0.1, 0.36, 0, 0.12],
      ] as const) {
        const g = lathe(
          [
            [0, 0],
            [r * 0.8, 0.02],
            [r, h * 0.24],
            [r * 0.7, h * 0.52],
            [r * 0.24, h * 0.84],
            [0, h],
          ],
          24,
        );
        const f = put(root, g, glow(c, 0.55), [x, 0.1, z]);
        f.castShadow = false;
        flames.push(f);
      }
      return {
        root,
        tap: lit.flip,
        on: () => lit.on,
        burst: { colors: ["#ffa53a", "#ffe08a"], count: 9, y: 0.4, force: 1.6 },
        tick: (dt, t) => {
          lit.tick(dt, 5);
          embers.emissiveIntensity = 0.15 + lit.k;
          flames.forEach((f, i) => {
            f.scale.set(
              lit.k * (1 + 0.08 * Math.sin(t * 9 + i * 2)) + 1e-3,
              lit.k * (1 + 0.16 * Math.sin(t * 11 + i * 1.7) + 0.08 * Math.sin(t * 23 + i)) + 1e-3,
              lit.k + 1e-3,
            );
            f.rotation.z = 0.1 * Math.sin(t * 6 + i * 2.1);
          });
        },
        light: {
          color: "#ff9a4a",
          at: [0, 0.75, 0.1],
          power: () => 7 * lit.k * (1 + 0.1 * Math.sin(performance.now() / 70)),
        },
      };
    },
  },
  flowers: {
    r: 0.36,
    draw: "look",
    make: () => {
      const root = group(),
        heads: THREE.Group[] = [],
        shake = shaker(12, 2.4);
      for (const [i, [x, z, h, c]] of (
        [
          [0, 0, 0.62, "#ff8fb1"],
          [-0.22, 0.1, 0.44, "#ffd25e"],
          [0.24, 0.05, 0.5, "#a58bff"],
          [0.05, 0.24, 0.34, "#ffffff"],
          [-0.1, -0.2, 0.52, "#ff7a6b"],
        ] as const
      ).entries()) {
        const s = group(root, [x, 0, z]),
          head = group(s, [0, h, 0]);
        put(s, tube(0.014, 0.018, h, 10), "#5aa86c", [0, h / 2, 0]);
        put(s, ball(), "#5aa86c", [0.07, h * 0.4, 0], [0.08, 0.022, 0.04], [0, 0, 0.5]);
        head.rotation.x = 0.85;
        for (let k = 0; k < 6; k++) {
          const a = (k / 6) * TAU;
          put(head, ball(), c, [0.078 * Math.cos(a), 0, 0.078 * Math.sin(a)], [0.056, 0.02, 0.056]);
        }
        put(
          head,
          ball(),
          c === "#ffd25e" ? "#c77f3a" : "#ffc94d",
          [0, 0.018, 0],
          [0.045, 0.028, 0.045],
        );
        s.userData.i = i;
        heads.push(s);
      }
      return {
        root,
        tap: shake.start,
        burst: { colors: ["#ff8fb1", "#ffd25e", "#a58bff"], count: 10, y: 0.5, force: 1.7 },
        tick: (dt, t) => {
          const k = shake.tick(dt, t);
          heads.forEach((s, i) => {
            s.rotation.z = 0.05 * Math.sin(t * 1.3 + i) + 0.35 * k;
          });
        },
      };
    },
  },
  log: {
    r: 0.72,
    draw: "sit",
    seat: 0.46,
    make: () => {
      const root = group();
      put(root, tube(0.24, 0.25, 1.6, 36), "#96684a", [0, 0.24, 0], 1, [0, 0, Math.PI / 2]);
      for (const s of [-1, 1])
        for (const [r, c] of [
          [0.2, "#e9c79d"],
          [0.13, "#d3a878"],
          [0.06, "#e9c79d"],
        ] as const)
          put(root, tube(r, r, 0.012, 32), c, [s * (0.803 + (0.2 - r) * 0.04), 0.24, 0], 1, [
            0,
            0,
            Math.PI / 2,
          ]);
      put(root, tube(0.06, 0.07, 0.22, 20), "#96684a", [0.42, 0.42, 0.14], 1, [0.7, 0, 0]);
      for (const [x, r] of [
        [-0.5, 0.15],
        [-0.3, 0.1],
      ])
        put(root, ball(), "#79bd77", [x, 0.45, 0.06], [r, 0.035, r * 0.8]);
      return { root };
    },
  },
  // -- the beach
  palm: {
    r: 0.36,
    draw: "startle",
    make: () => {
      const root = group(),
        top = group(root, [0.42, 2.45, 0]),
        shake = shaker(13, 2.2),
        leaves: THREE.Group[] = [];
      for (let i = 0; i < 9; i++) {
        const k = i / 8;
        put(
          root,
          tube(0.115 - 0.035 * k, 0.135 - 0.035 * k, 0.31, 24),
          i % 2 ? "#c09467" : "#b08457",
          [0.42 * k * k, 0.14 + 0.285 * i, 0],
          1,
          [0, 0, -0.32 * k],
        );
      }
      for (let i = 0; i < 8; i++) {
        const a = group(top);
        a.rotation.y = (i / 8) * TAU;
        const s = new THREE.Shape();
        s.moveTo(0, -0.03);
        s.quadraticCurveTo(0.6, -0.3, 1.25, 0);
        s.quadraticCurveTo(0.6, 0.3, 0, 0.03);
        const g = new THREE.ExtrudeGeometry(s, {
          depth: 0.012,
          bevelEnabled: false,
          curveSegments: 18,
        });
        g.rotateX(-Math.PI / 2);
        const p = g.attributes.position;
        for (let j = 0; j < p.count; j++) {
          const x = p.getX(j),
            z = p.getZ(j);
          p.setY(j, p.getY(j) + 0.36 * x - 0.52 * x * x - 0.5 * Math.abs(z));
        }
        g.computeVertexNormals();
        put(a, g, i % 2 ? "#4fae6d" : "#62bf7a");
        leaves.push(a);
      }
      for (const [x, z] of [
        [0.13, 0.12],
        [-0.12, 0.13],
        [0.02, -0.15],
      ])
        put(top, ball(), "#7d5638", [x, -0.12, z], 0.11);
      return {
        root,
        tap: shake.start,
        burst: { colors: ["#7d5638", "#62bf7a"], count: 6, y: 2.3, force: 0.8 },
        tick: (dt, t) => {
          const k = shake.tick(dt, t);
          leaves.forEach((l, i) => {
            l.rotation.z = 0.035 * Math.sin(t * 1.2 + i * 1.3) + 0.12 * k;
          });
        },
      };
    },
  },
  umbrella: {
    r: 0.24,
    draw: "cheer",
    make: () => {
      const root = group(),
        open = toggle(true),
        tilt = group(root),
        cover = group(tilt, [0, 2.2, 0]);
      tilt.rotation.z = -0.13;
      put(tilt, tube(0.026, 0.026, 2.3, 14), "#fbf6ee", [0, 1.12, 0]);
      for (let i = 0; i < 8; i++) {
        const g = new THREE.SphereGeometry(1.25, 10, 14, (i / 8) * TAU, TAU / 8, 0, 0.92),
          m = skin(i % 2 ? "#fff8ee" : "#ff7f6a").clone();
        m.side = THREE.DoubleSide;
        put(cover, g, m, [0, -1.22, 0]);
      }
      put(tilt, ball(), "#ffd25e", [0, 2.26, 0], 0.055);
      return {
        root,
        tap: open.flip,
        on: () => open.on,
        tick: (dt, t) => {
          open.tick(dt, 6);
          const w = 0.16 + 0.84 * open.k;
          cover.scale.set(w, 1 + 0.5 * (1 - open.k), w);
          cover.position.y = 2.2 + 0.6 * (1 - open.k) * 0.98;
          cover.rotation.y = 0.05 * Math.sin(t * 0.7);
        },
      };
    },
  },
  deckchair: {
    r: 0.8,
    draw: "sit",
    seat: 0.46,
    make: () => {
      const root = group();
      for (const s of [-1, 1]) {
        put(root, box(0.07, 0.07, 1.75, 0.03), "#d9ae7c", [0.5 * s, 0.34, 0.08]);
        put(root, box(0.07, 0.95, 0.07, 0.03), "#d9ae7c", [0.5 * s, 0.7, -0.84], 1, [-0.45, 0, 0]);
        for (const z of [-0.55, 0.8])
          put(root, box(0.07, 0.34, 0.07, 0.03), "#d9ae7c", [0.5 * s, 0.17, z]);
      }
      for (let i = 0; i < 7; i++)
        put(root, box(0.93, 0.05, 0.22, 0.02), i % 2 ? "#ffffff" : "#57b8d6", [
          0,
          0.4,
          0.84 - i * 0.225,
        ]);
      for (let i = 0; i < 4; i++)
        put(
          root,
          box(0.93, 0.05, 0.24, 0.02),
          i % 2 ? "#57b8d6" : "#ffffff",
          [0, 0.5 + i * 0.2, -0.7 - i * 0.1],
          1,
          [1.12, 0, 0],
        );
      return { root };
    },
  },
  castle: {
    r: 0.55,
    draw: "cheer",
    make: () => {
      const root = group(),
        flag = glow("#ff6f61", 0.15),
        hop = { v: 0, y: 0 },
        body = group(root),
        sand = "#efcf94",
        dark = "#dfb877";
      put(body, box(0.8, 0.36, 0.8, 0.05), sand, [0, 0.18, 0]);
      for (const [x, z, h] of [
        [-0.36, 0.36, 0.55],
        [0.36, 0.36, 0.55],
        [-0.36, -0.36, 0.55],
        [0.36, -0.36, 0.55],
        [0, 0, 0.86],
      ]) {
        put(body, tube(0.15, 0.17, h, 28), sand, [x, h / 2, z]);
        put(body, cone(0.19, 0.24, 28), dark, [x, h + 0.12, z]);
      }
      put(body, ball(), dark, [0, 0.12, 0.4], [0.11, 0.17, 0.03]);
      const pole = group(body, [0, 1.08, 0]);
      put(pole, tube(0.01, 0.01, 0.3, 8), "#8a6b4a", [0, 0.12, 0]);
      put(pole, box(0.2, 0.12, 0.015, 0.006), flag, [0.11, 0.2, 0]);
      return {
        root,
        tap: () => {
          hop.v = 2;
        },
        burst: { colors: ["#efcf94", "#ffd25e", "#ff6f61"], count: 14, y: 0.9, force: 1.9 },
        tick: (dt, t) => {
          hop.v -= 12 * dt;
          hop.y = Math.max(0, hop.y + hop.v * dt);
          if (!hop.y) hop.v = 0;
          body.position.y = hop.y;
          pole.rotation.y = 0.35 * Math.sin(t * 2.2);
        },
      };
    },
  },
  beachball: rolling(0.32, (b) => {
    const colors = ["#ff6f61", "#ffffff", "#ffc94d", "#ffffff", "#4aa8e0", "#ffffff"];
    colors.forEach((c, i) =>
      put(b, new THREE.SphereGeometry(0.32, 10, 26, (i / 6) * TAU, TAU / 6), skin(c, 0.35)),
    );
    for (const s of [-1, 1]) put(b, ball(), "#ffffff", [0, 0.305 * s, 0], [0.07, 0.025, 0.07]);
  }),
  // -- space
  rocket: {
    r: 0.5,
    draw: "startle",
    make: () => {
      const root = group(),
        ship = group(root),
        fire = put(ship, cone(0.17, 0.7, 28), glow("#ffb04a", 1.8), [0, -0.05, 0], 1, [
          Math.PI,
          0,
          0,
        ]);
      let t0 = -1;
      fire.castShadow = false;
      put(
        ship,
        lathe([
          [0, 0.42],
          [0.26, 0.42],
          [0.36, 0.8],
          [0.38, 1.2],
          [0.3, 1.65],
          [0.17, 1.95],
          [0, 2.12],
        ]),
        skin("#f6f3f8", 0.35),
      );
      put(
        ship,
        lathe([
          [0.302, 1.64],
          [0.172, 1.95],
          [0, 2.125],
        ]),
        skin("#ff6f61", 0.4),
        [0, 0.006, 0],
        [1.02, 1, 1.02],
      );
      put(ship, tube(0.24, 0.2, 0.13), skin("#6b6675", 0.4), [0, 0.37, 0]);
      put(ship, ring(0.16, 0.035), skin("#6b6675", 0.35), [0, 1.24, 0.36]);
      put(ship, ball(), glow("#7fd8ff", 0.5), [0, 1.24, 0.335], [0.15, 0.15, 0.05]);
      for (let i = 0; i < 3; i++) {
        const a = group(ship);
        a.rotation.y = (i / 3) * TAU + Math.PI / 6;
        const s = new THREE.Shape();
        s.moveTo(0, 0.55);
        s.quadraticCurveTo(0.34, 0.4, 0.36, -0.05);
        s.lineTo(0.26, -0.05);
        s.quadraticCurveTo(0.16, 0.18, 0, 0.12);
        s.closePath();
        const g = new THREE.ExtrudeGeometry(s, {
          depth: 0.05,
          bevelSize: 0.015,
          bevelThickness: 0.015,
          bevelSegments: 3,
        });
        put(a, g, skin("#ff6f61", 0.4), [0.27, 0.42 - 0.3, -0.025]);
      }
      return {
        root,
        tap: () => {
          if (t0 < 0) t0 = 0;
        },
        burst: { colors: ["#ffffff", "#d8d2e4", "#ffb04a"], count: 18, y: 0.15, force: 1.4 },
        tick: (dt, t) => {
          if (t0 >= 0) t0 += dt;
          const up =
            t0 < 0
              ? 0
              : t0 < 0.7
                ? 0
                : t0 < 2.6
                  ? Math.pow((t0 - 0.7) / 1.9, 2.4) * 11
                  : t0 < 3.2
                    ? 11
                    : 11 * Math.pow(Math.max(0, 1 - (t0 - 3.2) / 2.2), 2);
          const rumble = t0 >= 0 && t0 < 1.4 ? 1 : 0;
          ship.position.set(rumble * 0.02 * Math.sin(t * 70), up, 0);
          ship.rotation.y = up * 0.35;
          const burn = t0 >= 0 && !(t0 > 2.6 && t0 < 3.2) ? 1 : 0;
          fire.visible = burn > 0;
          fire.scale.set(1, burn * (0.9 + 0.25 * Math.sin(t * 41)) + 1e-3, 1);
          if (t0 > 5.4) t0 = -1;
        },
        light: {
          color: "#ffb04a",
          at: [0, 0.3, 0.5],
          power: () => ((t0 >= 0 && t0 < 1.6) || t0 > 4.3 ? 9 : 0),
        },
      };
    },
  },
  flag: {
    r: 0.16,
    draw: "cheer",
    make: () => {
      const root = group(),
        cloth = new THREE.PlaneGeometry(0.8, 0.5, 18, 8);
      cloth.translate(0.4, 0, 0);
      const m = accent.clone(); // a cloth has two sides
      m.side = THREE.DoubleSide;
      m.color = accent.color;
      put(root, tube(0.022, 0.022, 1.75, 12), "#d8d4e0", [0, 0.87, 0]);
      put(root, ball(), "#ffd25e", [0, 1.77, 0], 0.05);
      const f = put(root, cloth, m, [0.015, 1.46, 0]),
        p = cloth.attributes.position;
      const mark = put(root, plate(star(5, 0.13, 0.06), 0.01, 0.006), "#ffffff", [0.4, 1.46, 0]);
      let wild = 0;
      return {
        root,
        tap: () => {
          wild = 1;
        },
        tick: (dt, t) => {
          wild = damp(wild, 0, 0.9, dt);
          const amp = 0.07 + 0.1 * wild,
            w = (x: number) => amp * x * 2 * Math.sin(x * 6 - t * (3 + 4 * wild));
          for (let i = 0; i < p.count; i++) p.setZ(i, w(p.getX(i)));
          p.needsUpdate = true;
          cloth.computeVertexNormals();
          mark.position.z = w(0.385) + 0.014;
          mark.rotation.y = -(w(0.45) - w(0.33)) / 0.12;
          f.visible = true;
        },
      };
    },
  },
  crystal: {
    r: 0.46,
    draw: "look",
    make: () => {
      const root = group(),
        hue = ["#8f7bff", "#4fd6e8", "#ff7ac0"],
        m = glow("#8f7bff", 0.7),
        to = new THREE.Color(hue[0]);
      m.roughness = 0.12;
      let n = 0,
        flash = 0;
      for (const [x, z, h, r, tz, tx] of [
        [0, 0, 1.15, 0.2, 0, 0],
        [0.26, 0.08, 0.75, 0.15, -0.35, 0.1],
        [-0.25, 0.06, 0.82, 0.15, 0.32, 0.05],
        [0.05, 0.26, 0.5, 0.12, -0.05, 0.42],
        [-0.05, -0.2, 0.7, 0.13, 0.05, -0.3],
      ]) {
        const g = group(root, [x, 0, z]);
        g.rotation.set(tx, 0, tz);
        put(g, new THREE.CylinderGeometry(r, r * 0.8, h * 0.75, 6), m, [0, h * 0.375, 0]);
        put(g, new THREE.ConeGeometry(r, h * 0.3, 6), m, [0, h * 0.9, 0]);
      }
      return {
        root,
        tap: () => {
          to.set(hue[++n % 3]);
          flash = 1;
        },
        burst: { colors: hue, count: 10, y: 0.9, force: 1.6 },
        tick: (dt, t) => {
          flash = damp(flash, 0, 2.5, dt);
          m.color.lerp(to, 1 - Math.exp(-6 * dt));
          m.emissive.copy(m.color);
          m.emissiveIntensity = 0.55 + 0.15 * Math.sin(t * 1.6) + 1.4 * flash;
        },
        light: { color: "#a99bff", at: [0, 0.9, 0.5], power: () => 3.2 + 7 * flash },
      };
    },
  },
  // -- the snow
  pine: {
    r: 0.5,
    draw: "cheer",
    make: () => {
      const root = group(),
        lit = toggle(true),
        bulbs: THREE.MeshStandardMaterial[] = [];
      put(root, tube(0.12, 0.15, 0.4, 24), "#8a5f43", [0, 0.2, 0]);
      for (const [y, r, h] of [
        [0.72, 0.82, 0.9],
        [1.24, 0.64, 0.82],
        [1.74, 0.45, 0.74],
      ]) {
        put(
          root,
          lathe([
            [0, -h / 2],
            [r * 0.92, -h / 2],
            [r, -h / 2 + 0.05],
            [r * 0.5, 0],
            [0.02, h / 2],
            [0, h / 2],
          ]),
          "#3f8d68",
          [0, y, 0],
        );
        put(
          root,
          lathe([
            [r * 0.5, 0.004],
            [r * 0.3, h * 0.2],
            [0.02, h / 2 + 0.01],
            [0, h / 2 + 0.01],
          ]),
          "#f7fbff",
          [0, y + 0.012, 0],
          [1.03, 1, 1.03],
        );
        for (let i = 0; i < 7; i++) {
          const a = (i / 7) * TAU + y,
            m = glow(["#ff6f61", "#ffd25e", "#6fc8ff", "#c79bff"][(i + Math.round(y * 3)) % 4], 1);
          bulbs.push(m);
          put(
            root,
            ball(),
            m,
            [r * 0.97 * Math.cos(a), y - h / 2 + 0.06, r * 0.97 * Math.sin(a)],
            0.055,
          ).castShadow = false;
        }
      }
      const top = put(
        root,
        plate(star(5, 0.19, 0.085), 0.03, 0.015),
        glow("#ffd25e", 0.9),
        [0, 2.27, 0],
      );
      return {
        root,
        tap: lit.flip,
        on: () => lit.on,
        tick: (dt, t) => {
          lit.tick(dt, 8);
          bulbs.forEach((m, i) => {
            m.emissiveIntensity = lit.k * (0.7 + 0.9 * Math.max(0, Math.sin(t * 2.4 + i * 1.9)));
          });
          top.rotation.y = 0.5 * Math.sin(t * 0.8);
          (top.material as THREE.MeshStandardMaterial).emissiveIntensity = 0.1 + 0.9 * lit.k;
        },
        light: { color: "#ffd9a0", at: [0, 1.3, 0.9], power: () => 4 * lit.k },
      };
    },
  },
  gift: {
    r: 0.4,
    draw: "cheer",
    make: () => {
      const root = group(),
        open = toggle(false),
        lid = group(root, [0, 0.5, -0.29]),
        ribbon = "#ffd25e";
      put(root, box(0.58, 0.48, 0.58, 0.04), accent, [0, 0.24, 0]);
      put(root, box(0.12, 0.485, 0.59, 0.02), ribbon, [0, 0.243, 0]);
      put(root, box(0.59, 0.485, 0.12, 0.02), ribbon, [0, 0.243, 0]);
      put(lid, box(0.64, 0.12, 0.64, 0.04), accent, [0, 0.03, 0.29]);
      put(lid, box(0.12, 0.13, 0.65, 0.02), ribbon, [0, 0.03, 0.29]);
      put(lid, box(0.65, 0.13, 0.12, 0.02), ribbon, [0, 0.03, 0.29]);
      for (const s of [-1, 1])
        put(lid, ring(0.085, 0.03), ribbon, [0.09 * s, 0.16, 0.29], [1, 0.75, 1], [0, 0, 0.5 * s]);
      return {
        root,
        tap: open.flip,
        on: () => open.on,
        burst: {
          colors: ["#ff6f61", "#ffd25e", "#6fc8ff", "#c79bff", "#7ee0a0"],
          count: 12,
          y: 0.6,
          force: 1.8,
        },
        tick: (dt) => {
          open.tick(dt, 6);
          lid.rotation.x = -1.9 * open.k;
        },
      };
    },
  },
  igloo: {
    r: 0.95,
    draw: "look",
    make: () => {
      const root = group(),
        light = glow("#ffcf8a", 0.9);
      put(root, new THREE.SphereGeometry(0.95, 48, 24, 0, TAU, 0, Math.PI / 2), "#eef6ff");
      for (const [a, r] of [
        [0.3, 0.955],
        [0.68, 0.955],
        [1.06, 0.955],
      ])
        put(
          root,
          ring(r * Math.cos(Math.PI / 2 - a), 0.012),
          "#cfe0f2",
          [0, r * Math.cos(a), 0],
          1,
          [Math.PI / 2, 0, 0],
        );
      put(
        root,
        new THREE.CylinderGeometry(0.44, 0.44, 0.5, 40, 1, false, -Math.PI / 2, Math.PI),
        "#f7fbff",
        [0, 0, 0.95],
        1,
        [-Math.PI / 2, 0, 0],
      );
      put(
        root,
        new THREE.CircleGeometry(0.33, 36, 0, Math.PI),
        light,
        [0, 0.01, 1.206],
      ).castShadow = false;
      return {
        root,
        light: { color: "#ffcf8a", at: [0, 0.4, 1.5], power: () => 2.5 },
        burst: { colors: ["#ffffff", "#dff0ff"], count: 8, y: 0.9, force: 1.2 },
        tap: () => {},
      };
    },
  },
  snowball: rolling(0.26, (b) => {
    put(b, new THREE.IcosahedronGeometry(0.26, 3), skin("#f7fbff", 0.9));
    for (const [x, y, z] of [
      [0.6, 0.6, 0.5],
      [-0.7, 0.2, 0.6],
      [0.1, -0.8, 0.5],
      [0.3, 0.3, -0.9],
      [-0.5, 0.7, -0.4],
    ])
      put(b, ball(), "#e2edf8", [x * 0.25, y * 0.25, z * 0.25], 0.045);
  }),
  sled: {
    r: 0.75,
    draw: "sit",
    seat: 0.4,
    make: () => {
      const root = group();
      for (const s of [-1, 1]) {
        put(
          root,
          rod(
            0.035,
            [0.4 * s, 0.04, -0.75],
            [0.4 * s, 0.04, 0.4],
            [0.4 * s, 0.12, 0.8],
            [0.4 * s, 0.42, 0.92],
            [0.4 * s, 0.5, 0.74],
          ),
          "#e8604f",
        );
        for (const z of [-0.5, 0.35])
          put(root, tube(0.028, 0.028, 0.3, 12), "#e8604f", [0.4 * s, 0.18, z]);
      }
      for (let i = 0; i < 4; i++)
        put(root, box(0.24, 0.06, 1.5, 0.025), i % 2 ? "#d9a873" : "#e6bb88", [
          -0.39 + i * 0.26,
          0.36,
          -0.05,
        ]);
      return { root };
    },
  },
  // -- under the sea
  coral: {
    r: 0.45,
    draw: "look",
    make: () => {
      const root = group(),
        arms: THREE.Group[] = [],
        shake = shaker(9, 2);
      for (const [x, z, h, c, lean] of [
        [0, 0, 1.15, "#ff7d8e", 0.05],
        [-0.22, 0.08, 0.8, "#ff9a76", 0.35],
        [0.24, 0.02, 0.9, "#ff7d8e", -0.3],
        [0.05, 0.22, 0.6, "#c58bff", -0.1],
      ] as const) {
        const g = group(root, [x, 0, z]);
        g.rotation.z = lean;
        g.userData.lean = lean;
        put(g, rod(0.07, [0, 0, 0], [0.03, h * 0.5, 0], [0, h, 0.02]), c);
        put(g, ball(), c, [0, h, 0.02], 0.085);
        for (const s of [-1, 1]) {
          const y = h * (s > 0 ? 0.42 : 0.6);
          put(g, rod(0.05, [0, y, 0], [0.16 * s, y + 0.07, 0.02], [0.2 * s, y + 0.26, 0.03]), c);
          put(g, ball(), c, [0.2 * s, y + 0.27, 0.03], 0.062);
        }
        arms.push(g);
      }
      return {
        root,
        tap: shake.start,
        burst: { colors: ["#ffffff", "#bfeaff"], count: 10, y: 1, force: 1.4 },
        tick: (dt, t) => {
          const k = shake.tick(dt, t);
          arms.forEach((a, i) => {
            a.rotation.z = a.userData.lean + 0.04 * Math.sin(t * 0.9 + i) + 0.15 * k;
          });
        },
      };
    },
  },
  seaweed: {
    r: 0.3,
    draw: "look",
    make: () => {
      const root = group(),
        blades: { segs: THREE.Group[]; i: number }[] = [],
        shake = shaker(6, 1.4);
      for (let i = 0; i < 6; i++) {
        let at = group(root, [0.2 * Math.cos(i * 2.4), 0, 0.2 * Math.sin(i * 2.4)]);
        at.rotation.y = i * 1.1;
        const segs: THREE.Group[] = [];
        for (let k = 0; k < 6; k++) {
          put(
            at,
            ball(),
            i % 2 ? "#3fae8a" : "#58c79a",
            [0, 0.12, 0],
            [0.085 - 0.009 * k, 0.165, 0.025],
          );
          segs.push(at);
          at = group(at, [0, 0.22, 0]);
        }
        blades.push({ segs, i });
      }
      return {
        root,
        tap: shake.start,
        tick: (dt, t) => {
          const s = shake.tick(dt, t);
          blades.forEach(({ segs, i }) =>
            segs.forEach((g, k) => {
              g.rotation.z = 0.12 * Math.sin(t * 1.3 - k * 0.7 + i) + 0.12 * s;
            }),
          );
        },
      };
    },
  },
  shell: {
    r: 0.65,
    draw: "startle",
    make: () => {
      const root = group(),
        open = toggle(false),
        half = () => {
          const g = new THREE.SphereGeometry(0.62, 48, 18, 0, TAU, 0, Math.PI / 2),
            p = g.attributes.position;
          for (let i = 0; i < p.count; i++) {
            const x = p.getX(i),
              y = p.getY(i),
              z = p.getZ(i),
              a = Math.atan2(x, z + 0.55),
              k = 1 + 0.045 * Math.cos(a * 15);
            p.setXYZ(i, x * k, y * 0.42 * k, z * k);
          }
          g.computeVertexNormals();
          return g;
        },
        pink = skin("#ffb3c7", 0.45).clone();
      pink.side = THREE.DoubleSide;
      put(root, half(), pink, [0, 0.27, 0], 1, [Math.PI, 0, 0]);
      const lid = group(root, [0, 0.28, -0.58]);
      put(lid, half(), pink, [0, 0, 0.58]);
      put(root, ball(), "#ffe3ea", [0, 0.17, 0], [0.5, 0.1, 0.5]);
      const pearl = put(
        root,
        ball(),
        new THREE.MeshPhysicalMaterial({
          color: "#fffaf4",
          roughness: 0.15,
          clearcoat: 1,
          iridescence: 0.8,
          emissive: "#fff2e0",
          emissiveIntensity: 0.25,
        }),
        [0, 0.33, 0.08],
        0.17,
      );
      return {
        root,
        tap: open.flip,
        on: () => open.on,
        burst: { colors: ["#ffffff", "#bfeaff", "#ffb3c7"], count: 14, y: 0.4, force: 2 },
        tick: (dt, t) => {
          open.tick(dt, 5);
          lid.rotation.x = -1.15 * open.k - 0.05;
          pearl.position.y = 0.3 + 0.12 * open.k + 0.02 * Math.sin(t * 2) * open.k;
          pearl.rotation.y = t;
        },
        light: { color: "#fff0dc", at: [0, 0.6, 0.4], power: () => 3.5 * open.k },
      };
    },
  },
  chest: {
    r: 0.6,
    draw: "cheer",
    make: () => {
      const root = group(),
        open = toggle(false),
        wood = "#9a6640",
        gold = "#ffce57";
      put(root, box(1, 0.46, 0.66, 0.05), wood, [0, 0.23, 0]);
      const lid = group(root, [0, 0.46, -0.33]);
      put(
        lid,
        new THREE.CylinderGeometry(0.33, 0.33, 1, 36, 1, false, 0, Math.PI),
        wood,
        [0, 0, 0.33],
        [1, 1, 0.85],
        [0, 0, Math.PI / 2],
      ).rotation.set(0, 0, Math.PI / 2);
      for (const x of [-0.42, 0, 0.42]) {
        put(root, box(0.09, 0.47, 0.68, 0.02), gold, [x, 0.235, 0]);
        put(
          lid,
          new THREE.CylinderGeometry(0.34, 0.34, 0.09, 36, 1, false, 0, Math.PI),
          gold,
          [x, 0, 0.33],
          [1, 1, 0.86],
          [0, 0, Math.PI / 2],
        );
      }
      put(root, box(0.16, 0.18, 0.06, 0.03), gold, [0, 0.42, 0.35]);
      const coins = group(root),
        shine = glow(gold, 0.45);
      for (let i = 0; i < 16; i++)
        put(
          coins,
          tube(0.085, 0.085, 0.025, 20),
          shine,
          [0.36 * Math.sin(i * 2.3), 0.44 + 0.03 * (i % 3), 0.2 * Math.cos(i * 1.7)],
          1,
          [0.5 * Math.sin(i * 3), 0, 0.5 * Math.cos(i * 5)],
        );
      return {
        root,
        tap: open.flip,
        on: () => open.on,
        burst: { colors: [gold, "#ffe59a", "#fff6d8"], count: 8, y: 0.6, force: 1.4 },
        tick: (dt) => {
          open.tick(dt, 6);
          lid.rotation.x = -1.7 * open.k;
          coins.visible = open.k > 0.02;
        },
        light: { color: gold, at: [0, 0.8, 0.3], power: () => 6 * open.k },
      };
    },
  },
  // -- the rooftop
  neon: {
    r: 0.7,
    draw: "dance",
    make: () => {
      const root = group(),
        pink = glow("#ff5fae", 1.6),
        blue = glow("#55d8ff", 1.6),
        lit = toggle(true);
      for (const x of [-0.55, 0.55]) put(root, tube(0.03, 0.03, 1.1, 14), "#4c4858", [x, 0.55, 0]);
      put(root, box(1.6, 1.15, 0.1, 0.08), "#2c2938", [0, 1.55, 0]);
      // the platform's magnet, in light
      put(
        root,
        rod(
          0.045,
          [-0.32, 1.3, 0.1],
          [-0.32, 1.62, 0.1],
          [-0.2, 1.88, 0.1],
          [0, 1.96, 0.1],
          [0.2, 1.88, 0.1],
          [0.32, 1.62, 0.1],
          [0.32, 1.3, 0.1],
        ),
        pink,
      ).castShadow = false;
      put(root, ball(), blue, [0, 1.4, 0.11], 0.12).castShadow = false;
      for (const s of [-1, 1])
        put(
          root,
          rod(0.028, [0.52 * s, 1.35, 0.09], [0.62 * s, 1.55, 0.09], [0.52 * s, 1.75, 0.09]),
          blue,
        ).castShadow = false;
      return {
        root,
        tap: lit.flip,
        on: () => lit.on,
        tick: (dt, t) => {
          lit.tick(dt, 14);
          const buzz = lit.k * (Math.sin(t * 1.7) > 0.985 ? 0.4 : 1);
          pink.emissiveIntensity = 0.05 + 1.7 * buzz;
          blue.emissiveIntensity = 0.05 + 1.5 * lit.k;
        },
        light: { color: "#ff6fb8", at: [0, 1.4, 0.8], power: () => 8 * lit.k },
      };
    },
  },
  telescope: {
    r: 0.5,
    draw: "look",
    make: () => {
      const root = group(),
        head = group(root, [0, 1.12, 0]);
      let aim = 0.5,
        turn = 0.4;
      for (let i = 0; i < 3; i++) {
        const a = (i / 3) * TAU + 0.5;
        put(
          root,
          rod(
            0.028,
            [0, 1.08, 0],
            [0.2 * Math.cos(a), 0.54, 0.2 * Math.sin(a)],
            [0.4 * Math.cos(a), 0, 0.4 * Math.sin(a)],
          ),
          "#c89a63",
        );
      }
      put(root, ball(), "#4c4858", [0, 1.1, 0], 0.08);
      const pipe = group(head);
      put(pipe, tube(0.12, 0.105, 0.95), skin("#f3eff8", 0.35), [0, 0.08, 0.12], 1, [
        Math.PI / 2,
        0,
        0,
      ]);
      put(pipe, tube(0.14, 0.14, 0.12), accent, [0, 0.08, 0.6], 1, [Math.PI / 2, 0, 0]);
      put(pipe, tube(0.055, 0.055, 0.22), "#4c4858", [0, 0.08, -0.44], 1, [Math.PI / 2, 0, 0]);
      put(pipe, tube(0.12, 0.12, 0.02), glow("#7fd8ff", 0.3), [0, 0.08, 0.655], 1, [
        Math.PI / 2,
        0,
        0,
      ]);
      return {
        root,
        tap: () => {
          aim = 0.25 + Math.random() * 0.7;
          turn = (Math.random() - 0.5) * 2.4;
        },
        tick: (dt) => {
          pipe.rotation.x = damp(pipe.rotation.x, -aim, 3, dt);
          head.rotation.y = damp(head.rotation.y, turn, 3, dt);
        },
      };
    },
  },
  bulbs: {
    r: 0.3,
    draw: "dance",
    make: () => {
      const root = group(),
        lit = toggle(true),
        lamps: THREE.MeshStandardMaterial[] = [],
        w = 1.5;
      for (const s of [-1, 1]) {
        put(root, tube(0.025, 0.025, 2.2, 12), "#4c4858", [w * s, 1.1, 0]);
        put(root, tube(0.2, 0.22, 0.1), "#6b6675", [w * s, 0.05, 0]);
      }
      const y = (x: number) => 1.72 + 0.45 * (x / w) ** 2;
      put(
        root,
        rod(
          0.012,
          ...[-1, -0.5, 0, 0.5, 1].map((k) => [k * w, y(k * w), 0] as [number, number, number]),
        ),
        "#4c4858",
      );
      for (let i = 0; i < 8; i++) {
        const x = -w + (2 * w * (i + 0.5)) / 8,
          m = glow("#ffd894", 1);
        lamps.push(m);
        put(root, tube(0.025, 0.025, 0.06, 10), "#4c4858", [x, y(x) - 0.04, 0]);
        put(root, ball(), m, [x, y(x) - 0.12, 0], 0.065).castShadow = false;
      }
      return {
        root,
        tap: lit.flip,
        on: () => lit.on,
        tick: (dt, t) => {
          lit.tick(dt, 9);
          lamps.forEach((m, i) => {
            m.emissiveIntensity = lit.k * (1.3 + 0.4 * Math.sin(t * 2 + i));
          });
        },
        light: { color: "#ffd08a", at: [0, 1.6, 0.4], power: () => 7 * lit.k },
      };
    },
  },
  // -- the study
  desk: {
    r: 0.95,
    draw: "look",
    make: () => {
      const root = group(),
        wood = "#7a5236",
        lit = toggle(true),
        screen = glow("#a9c8ff", 0.7),
        steel = skin("#b9bcc6", 0.35);
      put(root, box(1.9, 0.08, 0.9, 0.03), wood, [0, 0.92, 0]);
      for (const x of [-0.84, 0.84])
        for (const z of [-0.36, 0.36])
          put(root, box(0.07, 0.9, 0.07, 0.02), "#2f2c33", [x, 0.45, z]);
      put(root, box(0.5, 0.3, 0.8, 0.02), wood, [0.58, 0.74, 0]);
      put(root, box(0.12, 0.015, 0.02, 0.005), steel, [0.58, 0.76, 0.41]);
      // a laptop, open towards the room
      put(root, box(0.62, 0.025, 0.42, 0.012), steel, [-0.2, 0.975, 0.05]);
      const lid = group(root, [-0.2, 0.985, -0.15]);
      lid.rotation.x = -0.28;
      put(lid, box(0.62, 0.42, 0.02, 0.012), steel, [0, 0.21, 0]);
      put(lid, box(0.57, 0.36, 0.012, 0.004), screen, [0, 0.215, 0.008]).castShadow = false;
      put(
        root,
        lathe([
          [0, 0],
          [0.06, 0],
          [0.07, 0.13],
          [0.06, 0.13],
          [0.055, 0.02],
          [0, 0.02],
        ]),
        "#e9e4da",
        [0.38, 0.96, 0.18],
      );
      [
        ["#4d5f7d", 0],
        ["#a98b5d", 0.045],
        ["#5d6f63", 0.09],
      ].forEach(([c, y], i) =>
        put(
          root,
          box(0.34, 0.04, 0.24, 0.008),
          c as string,
          [0.62, 0.985 + (y as number), -0.14],
          1,
          [0, 0.12 * (i - 1), 0],
        ),
      );
      return {
        root,
        tap: lit.flip,
        on: () => lit.on,
        tick: (dt) => {
          lit.tick(dt, 10);
          screen.emissiveIntensity = 0.02 + 0.75 * lit.k;
        },
        light: { color: "#a9c8ff", at: [-0.2, 1.2, 0.4], power: () => 2 * lit.k },
      };
    },
  },
  shelf: {
    r: 0.8,
    draw: "look",
    make: () => {
      const root = group(),
        wood = "#6b4830",
        books = ["#4d5f7d", "#7d3f3f", "#5d6f63", "#a98b5d", "#3f3d4c", "#8a8f9c", "#d8cfbd"];
      for (const x of [-0.76, 0.76]) put(root, box(0.06, 2.3, 0.42, 0.015), wood, [x, 1.15, 0]);
      put(root, box(1.52, 2.3, 0.04, 0.01), "#5a3c28", [0, 1.15, -0.19]);
      for (let i = 0; i < 5; i++)
        put(root, box(1.52, 0.05, 0.42, 0.012), wood, [0, 0.06 + i * 0.555, 0]);
      for (let row = 0; row < 4; row++) {
        let x = -0.68,
          n = row * 7;
        while (x < (row === 1 ? 0.15 : row === 2 ? 0.35 : 0.62)) {
          const w = 0.055 + (0.035 * ((n * 7) % 5)) / 4,
            h = 0.32 + (0.1 * ((n * 3) % 4)) / 3;
          put(root, box(w, h, 0.26, 0.008), books[(n * 5) % 7], [
            x + w / 2,
            0.085 + row * 0.555 + h / 2,
            0.02,
          ]);
          x += w + 0.008;
          n++;
        }
      }
      put(root, ball(), "#c9a45c", [0.45, 0.76, 0.03], 0.12);
      put(root, tube(0.08, 0.1, 0.04), "#2f2c33", [0.45, 0.66, 0.03]);
      put(
        root,
        lathe([
          [0, 0],
          [0.07, 0],
          [0.1, 0.12],
          [0.05, 0.24],
          [0.06, 0.27],
          [0, 0.27],
        ]),
        "#d8d3ca",
        [0.55, 1.195, 0.03],
      );
      return { root };
    },
  },
  armchair: {
    r: 0.75,
    draw: "sit",
    seat: 0.52,
    make: () => {
      const root = group(),
        hide = skin("#7b4a34", 0.45);
      put(root, box(1.25, 0.3, 0.95, 0.1), hide, [0, 0.3, 0]);
      put(root, box(1.05, 0.18, 0.78, 0.08), hide, [0, 0.47, 0.06]);
      put(root, box(1.25, 0.95, 0.26, 0.12), hide, [0, 0.72, -0.42], 1, [-0.12, 0, 0]);
      for (const s of [-1, 1]) {
        put(root, box(0.22, 0.58, 0.95, 0.1), hide, [0.6 * s, 0.46, 0]);
        for (const z of [-0.36, 0.36])
          put(root, tube(0.03, 0.022, 0.16, 14), "#2f2c33", [0.5 * s, 0.08, z]);
      }
      return { root };
    },
  },
} satisfies Record<string, ItemDef>;

export type ItemKind = keyof typeof ITEMS;
export const ITEM_KINDS = Object.keys(ITEMS) as ItemKind[];
const settled = Object.fromEntries(
  ITEM_KINDS.map((kind) => {
    const def: ItemDef = ITEMS[kind];
    return [
      kind,
      {
        ...def,
        make: () => {
          const made = def.make();
          settle(made.root);
          return made;
        },
      },
    ];
  }),
) as Record<ItemKind, ItemDef>;
export const itemDef = (kind: ItemKind): ItemDef => settled[kind];
export const isItem = (kind: string): kind is ItemKind =>
  Object.prototype.hasOwnProperty.call(ITEMS, kind);
