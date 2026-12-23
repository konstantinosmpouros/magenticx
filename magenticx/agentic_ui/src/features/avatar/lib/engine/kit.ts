/**
 * The model shop's tools: one material per colour, and a short way to put a shape somewhere.
 * Colours of the things are their own (they are artwork); only the accents follow the app's theme.
 */
import * as THREE from "three";
import { RoundedBoxGeometry } from "three/examples/jsm/geometries/RoundedBoxGeometry.js";

export type V3 = [number, number, number];
type Skin = THREE.Material | string;

/** Quieter than written: less saturated, a touch deeper. Whites and greys stay as they are. */
export function quiet(color: string) {
  const c = new THREE.Color(color),
    h = { h: 0, s: 0, l: 0 };
  c.getHSL(h);
  return c.setHSL(h.h, h.s * 0.62, h.l > 0.9 ? h.l : h.l * 0.93);
}

const skins = new Map<string, THREE.MeshStandardMaterial>();

/** Shared by everything with this colour. Never change one: use `glow` for a part that lights up. */
export function skin(color: string, roughness = 0.7) {
  const key = color + roughness;
  if (!skins.has(key))
    skins.set(key, new THREE.MeshStandardMaterial({ color: quiet(color), roughness }));
  return skins.get(key)!;
}
export const glow = (color: string, power = 1) =>
  new THREE.MeshStandardMaterial({
    color: quiet(color),
    emissive: quiet(color),
    emissiveIntensity: power,
    roughness: 0.5,
  });

/** The theme's own colours, repainted by World.recolor(). */
export const accent = new THREE.MeshStandardMaterial({ roughness: 0.85 });
export const accentSoft = new THREE.MeshStandardMaterial({ roughness: 0.9 });
export const accentPale = new THREE.MeshStandardMaterial({ roughness: 0.9 });

export function put(
  parent: THREE.Object3D,
  geo: THREE.BufferGeometry,
  mat: Skin,
  at: V3 = [0, 0, 0],
  size: V3 | number = 1,
  turn: V3 = [0, 0, 0],
) {
  const m = new THREE.Mesh(geo, typeof mat === "string" ? skin(mat) : mat);
  m.position.set(...at);
  if (typeof size === "number") m.scale.setScalar(size);
  else m.scale.set(...size);
  m.rotation.set(...turn);
  m.castShadow = m.receiveShadow = true;
  parent.add(m);
  return m;
}
export function group(parent?: THREE.Object3D, at: V3 = [0, 0, 0]) {
  const g = new THREE.Group();
  g.position.set(...at);
  parent?.add(g);
  return g;
}

const unit = new THREE.SphereGeometry(1, 36, 26);
export const ball = () => unit;
export const box = (w: number, h: number, d: number, r = 0.05) =>
  new RoundedBoxGeometry(w, h, d, 4, Math.min(r, w / 2.01, h / 2.01, d / 2.01));
export const tube = (r0: number, r1: number, h: number, n = 40) =>
  new THREE.CylinderGeometry(r0, r1, h, n);
export const cone = (r: number, h: number, n = 40) => new THREE.ConeGeometry(r, h, n);
export const pill = (r: number, l: number) => new THREE.CapsuleGeometry(r, l, 8, 20);
export const ring = (r: number, t: number, arc = Math.PI * 2) =>
  new THREE.TorusGeometry(r, t, 14, 56, arc);
export const lathe = (pts: [number, number][], n = 56) =>
  new THREE.LatheGeometry(
    pts.map(([x, y]) => new THREE.Vector2(x, y)),
    n,
  );
/** A curved rod through some points. */
export const rod = (r: number, ...pts: V3[]) =>
  new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(...p))),
    32,
    r,
    14,
  );
/** A flat shape with thickness and soft edges, centred. */
export function plate(shape: THREE.Shape, depth: number, bevel = 0.02) {
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelSize: bevel,
    bevelThickness: bevel,
    bevelSegments: 4,
    curveSegments: 20,
  });
  g.center();
  return g;
}
export function star(points: number, r0: number, r1: number) {
  const s = new THREE.Shape();
  for (let i = 0; i < points * 2; i++) {
    const a = (i / (points * 2)) * Math.PI * 2 + Math.PI / 2,
      r = i % 2 ? r1 : r0;
    if (i) s.lineTo(Math.cos(a) * r, Math.sin(a) * r);
    else s.moveTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  s.closePath();
  return s;
}
