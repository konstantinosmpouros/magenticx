/**
 * Hats and glasses. A hat is built with its brim on the ground and about 0.6 wide; each body says how
 * big it wears it and how deep it sits. Glasses are built to measure, around the character's own eyes.
 */
import * as THREE from "three";

import { accent, ball, group, lathe, pill, put, ring, rod, skin, tube } from "./kit";

export const HATS = ["none", "cap", "beanie", "top"] as const;
export const GLASSES = ["none", "round", "sun"] as const;
export type HatId = (typeof HATS)[number];
export type GlassesId = (typeof GLASSES)[number];
export type Look = { hat: HatId; glasses: GlassesId };
export const PLAIN: Look = { hat: "none", glasses: "none" };

const TAU = Math.PI * 2;

export function buildHat(id: HatId): THREE.Group | null {
  if (id === "none") return null;
  const g = group();
  switch (id) {
    case "cap":
      put(
        g,
        new THREE.SphereGeometry(0.3, 40, 20, 0, TAU, 0, Math.PI / 2),
        accent,
        [0, 0, 0],
        [1, 0.82, 1],
      );
      put(g, tube(0.3, 0.3, 0.05), accent, [0, 0.01, 0]);
      put(g, ball(), accent, [0, 0.012, 0.27], [0.25, 0.022, 0.24], [0.12, 0, 0]);
      put(g, ball(), "#ffffff", [0, 0.25, 0], [0.035, 0.018, 0.035]);
      put(
        g,
        new THREE.TorusGeometry(0.06, 0.026, 10, 28, Math.PI),
        "#ffffff",
        [0, 0.13, 0.272],
        1,
        [-0.45, 0, 0],
      ); // the platform's magnet
      break;
    case "beanie":
      put(
        g,
        new THREE.SphereGeometry(0.31, 40, 20, 0, TAU, 0, Math.PI / 2),
        "#4d5f7d",
        [0, 0.03, 0],
        [1, 1.02, 1],
      );
      put(g, ring(0.295, 0.05), "#c9ced8", [0, 0.03, 0], [1, 1, 1.35], [Math.PI / 2, 0, 0]);
      for (let i = 0; i < 16; i++) {
        const a = (i / 16) * TAU;
        put(g, pill(0.017, 0.07), "#dfe3ea", [0.34 * Math.cos(a), 0.03, 0.34 * Math.sin(a)]);
      }
      put(g, new THREE.IcosahedronGeometry(0.095, 2), "#c9ced8", [0, 0.38, 0]);
      break;
    case "top":
      put(
        g,
        lathe([
          [0, 0.02],
          [0.36, 0.035],
          [0.375, 0.02],
          [0.36, 0],
          [0, 0],
        ]),
        skin("#2a2834", 0.45),
      );
      put(
        g,
        lathe([
          [0.22, 0.02],
          [0.235, 0.4],
          [0.225, 0.42],
          [0, 0.42],
        ]),
        skin("#2a2834", 0.45),
      );
      put(g, tube(0.23, 0.226, 0.08), accent, [0, 0.07, 0]);
      break;
  }
  return g;
}

export function buildGlasses(id: GlassesId, eyeX: number, eyeH: number): THREE.Group | null {
  if (id === "none") return null;
  const g = group(),
    dark = skin("#23212c", 0.3),
    r = Math.min(eyeH * 1.28, eyeX * 0.86),
    wire = r * 0.1;
  if (id === "sun") {
    const lens = new THREE.MeshPhysicalMaterial({
      color: "#2b2748",
      roughness: 0.06,
      clearcoat: 1,
    });
    // straight on top, round below
    const pane = new THREE.Shape();
    pane.moveTo(-r * 0.78, r * 0.62).lineTo(r * 0.78, r * 0.62);
    pane.quadraticCurveTo(r * 0.98, r * 0.62, r * 0.96, r * 0.38);
    pane.bezierCurveTo(r * 0.9, -r * 0.55, r * 0.5, -r * 0.82, 0, -r * 0.82);
    pane.bezierCurveTo(-r * 0.5, -r * 0.82, -r * 0.9, -r * 0.55, -r * 0.96, r * 0.38);
    pane.quadraticCurveTo(-r * 0.98, r * 0.62, -r * 0.78, r * 0.62);
    const cut = new THREE.ExtrudeGeometry(pane, {
      depth: r * 0.08,
      bevelSize: r * 0.06,
      bevelThickness: r * 0.06,
      bevelSegments: 4,
      curveSegments: 16,
    });
    for (const s of [-1, 1]) put(g, cut, lens, [s * eyeX, r * 0.12, 0]);
    put(
      g,
      rod(
        r * 0.1,
        [-(eyeX + r * 0.86), r * 0.72, 0],
        [0, r * 0.78, r * 0.1],
        [eyeX + r * 0.86, r * 0.72, 0],
      ),
      accent,
    );
    return g;
  }
  const glass = new THREE.MeshPhysicalMaterial({
    color: "#ffffff",
    roughness: 0.03,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
  });
  for (const s of [-1, 1]) {
    put(g, ring(r, wire), dark, [s * eyeX, 0, 0]);
    const l = put(g, new THREE.CircleGeometry(r, 40), glass, [s * eyeX, 0, 0]);
    l.castShadow = false;
  }
  put(g, rod(wire * 0.9, [-(eyeX - r), 0, 0], [0, r * 0.22, 0.01], [eyeX - r, 0, 0]), dark);
  return g;
}
