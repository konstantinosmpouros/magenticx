/**
 * Fur for a character's body: the same surface drawn many times, each layer a little further out and
 * keeping only the dots where a strand is. One draw call. The ears bend and the strands lag behind
 * the body here, in the vertex shader, so moving fur costs nothing extra.
 * Written from scratch: three.js ships no fur.
 */
import * as THREE from "three";

import { Trail, trailUniforms } from "./trail";

/** A tile of strands: how close to a strand's middle, its height, its shade, and a slow wave for the clumps. */
function strands(size = 512, n = 58): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4),
    cell = size / n;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dots = Array.from({ length: n * n }, () => [
    0.2 + 0.6 * rnd(),
    0.2 + 0.6 * rnd(),
    0.45 + 0.55 * rnd(),
    rnd(),
  ]);
  const tau = Math.PI * 2,
    waves = Array.from({ length: 9 }, () => [
      1 + Math.floor(rnd() * 5),
      Math.floor(rnd() * 11) - 5,
      rnd() * tau,
    ]);
  for (let y = 0; y < size; y++)
    for (let x = 0; x < size; x++) {
      const cx = Math.floor(x / cell),
        cy = Math.floor(y / cell);
      let best = 9,
        dot = dots[0];
      for (let j = -1; j <= 1; j++)
        for (let i = -1; i <= 1; i++) {
          const d = dots[((cy + j + n) % n) * n + ((cx + i + n) % n)],
            far = Math.hypot(x / cell - cx - i - d[0], y / cell - cy - j - d[1]);
          if (far < best) {
            best = far;
            dot = d;
          }
        }
      const wave =
        waves.reduce((a, [u, v, p]) => a + Math.sin((tau * (u * x + v * y)) / size + p), 0) / 9;
      data.set(
        [
          255 * Math.max(0, 1 - best / 0.72),
          255 * dot[2],
          255 * dot[3],
          255 * (0.5 + 0.5 * Math.max(-1, Math.min(1, wave * 1.7))),
        ],
        (y * size + x) * 4,
      );
    }
  const t = new THREE.DataTexture(data, size, size, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}
let tile: THREE.DataTexture | null = null;

/** Ears: where they are hinged (x mirrored), and how high they reach. */
export type Ears = { x: number; y: number; top: number };
/** Fur is short around these: a middle, a radius left bare, and how far the short part goes. */
export type Bare = { at: THREE.Vector3; radius: number; soft: number; dark?: boolean };

const VERTEX = /* glsl */ `
  attribute vec2 aFur; attribute float aEar;
  uniform float uLayers, uLength, uTime; uniform vec3 uWind, uHinge; uniform vec4 uEars; uniform float uSpin;
  varying float vH; varying vec3 vBase; varying vec3 vFace; varying float vLong;
  mat3 earTurn() {
    vec2 e = (aEar < 0.0 ? uEars.xy : uEars.zw) * abs(aEar);
    float s = aEar < 0.0 ? 1.0 : -1.0, a = e.x * s, c = cos(a), d = sin(a), g = cos(e.y), h = sin(e.y);
    return mat3(c, d, 0.0, -d, c, 0.0, 0.0, 0.0, 1.0) * mat3(1.0, 0.0, 0.0, 0.0, g, h, 0.0, -h, g);
  }`;

export class Fur {
  private u = {
    uLayers: { value: 32 },
    uLength: { value: 0.125 },
    ...trailUniforms(),
    uEars: { value: new THREE.Vector4() },
    uHinge: { value: new THREE.Vector3() },
    uTile: { value: (tile ??= strands()) },
    uRoot: { value: new THREE.Color("#2b3550") },
    uTip: { value: new THREE.Color("#b9c6da") },
  };
  private trail: Trail;

  /** Grows fur on `skin`, which stays as the thing you can touch and the shadow. */
  constructor(skin: THREE.Mesh, bare: Bare[], ears: Ears, layers: number, middle: number) {
    this.trail = new Trail(skin, middle, this.u);
    const from = skin.geometry,
      pos = from.getAttribute("position"),
      n = pos.count,
      fur = new Float32Array(n * 2),
      ear = new Float32Array(n),
      v = new THREE.Vector3();
    from.computeBoundingBox();
    const top = ears.y,
      low = from.boundingBox!.min.y;
    for (let i = 0; i < n; i++) {
      v.fromBufferAttribute(pos, i);
      const up = (v.y - low) / (top - low); // long below, short on the crown
      let long = THREE.MathUtils.clamp(1 - 0.6 * up, 0.36, 0.86),
        dark =
          THREE.MathUtils.smoothstep(v.y, top - 0.3, top - 0.02) *
          (1 - THREE.MathUtils.smoothstep(v.y, ears.y + 0.04, ears.top) * 0.75);
      for (const b of bare)
        if (b.dark)
          dark = Math.max(
            dark,
            0.85 * (1 - THREE.MathUtils.smoothstep(v.distanceTo(b.at), b.radius, b.radius + 0.13)),
          );
      for (const b of bare)
        long = Math.min(
          long,
          0.04 + 0.96 * THREE.MathUtils.smoothstep(v.distanceTo(b.at), b.radius, b.radius + b.soft),
        );
      const bend =
        THREE.MathUtils.smoothstep(v.y, ears.y - 0.02, ears.top) *
        THREE.MathUtils.smoothstep(Math.abs(v.x), ears.x * 0.35, ears.x * 0.75);
      fur.set([long, dark], i * 2);
      ear[i] = Math.sign(v.x) * bend;
    }
    const g = new THREE.InstancedBufferGeometry();
    g.index = from.index;
    g.setAttribute("position", pos);
    g.setAttribute("normal", from.getAttribute("normal"));
    g.setAttribute("aFur", new THREE.BufferAttribute(fur, 2));
    g.setAttribute("aEar", new THREE.BufferAttribute(ear, 1));
    g.instanceCount = layers;
    this.u.uLayers.value = layers;
    this.u.uHinge.value.set(ears.x, ears.y, 0);

    const m = new THREE.MeshStandardMaterial({ roughness: 0.92, alphaToCoverage: true });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.u);
      s.vertexShader = s.vertexShader
        .replace("#include <common>", `#include <common>\n${VERTEX}`)
        .replace(
          "#include <beginnormal_vertex>",
          "#include <beginnormal_vertex>\nmat3 bend = earTurn(); objectNormal = bend * objectNormal;",
        )
        .replace(
          "#include <begin_vertex>",
          /* glsl */ `
          vH = 1.0 - float(gl_InstanceID) / (uLayers - 1.0); // the outer layers first: they hide the inner ones
          vBase = position; vFace = normal; vLong = aFur.y;
          vec3 hinge = vec3(aEar < 0.0 ? -uHinge.x : uHinge.x, uHinge.yz);
          vec3 transformed = aEar == 0.0 ? position : bend * (position - hinge) + hinge;
          float reach = uLength * aFur.x;
          vec3 down = vec3(0.0, -1.0, 0.0); down -= objectNormal * dot(down, objectNormal);
          vec3 lag = uWind + uSpin * vec3(position.z, 0.0, -position.x);
          lag += 0.05 * vec3(sin(uTime * 1.3 + position.y * 5.0 + position.x * 3.0), 0.0, cos(uTime * 1.1 + position.x * 4.0));
          lag -= objectNormal * min(0.0, dot(lag, objectNormal)); // never into the body
          transformed += reach * (objectNormal * (vH - 0.28 * vH * vH) + down * vH * vH * 0.95 + lag * vH * vH);`,
        );
      s.fragmentShader = s.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D uTile; uniform vec3 uRoot, uTip; varying float vH; varying vec3 vBase; varying vec3 vFace; varying float vLong;
          vec4 dots(float k) { vec3 w = pow(abs(vFace), vec3(7.0)); w /= w.x + w.y + w.z; vec3 q = vBase * k;
            vec2 lie = vec2(1.0, 0.3); // the strands lie down, so each one is seen lengthwise
            return texture2D(uTile, q.zy * lie) * w.x + texture2D(uTile, q.xz * 0.6) * w.y + texture2D(uTile, q.xy * lie) * w.z; }`,
        )
        .replace(
          "#include <map_fragment>",
          /* glsl */ `
          vec4 hair = dots(1.25), lock = dots(0.3); float clump = 0.6 * lock.r * 1.5 + 0.4 * lock.a;
          float tall = (0.55 + 0.45 * hair.g) * (0.45 + 0.75 * clump);
          float cover = hair.r + 0.06 - 0.74 * vH / tall; // thick at the root, a point at the tip
          if (vH > 0.02 && cover < 0.0) discard;
          vec3 shade = mix(uRoot, uTip, (0.08 + 0.76 * smoothstep(0.05, 0.85, vH)) * (0.72 + 0.34 * hair.b));
          diffuseColor.rgb = (0.86 - 0.24 * vLong) * mix(shade, mix(uRoot, uTip, 0.03 + 0.2 * vH * (0.5 + 0.7 * hair.b)), vLong * 0.94) * (0.62 + 0.38 * smoothstep(0.0, 0.5, vH));
          diffuseColor.a = vH > 0.02 ? clamp(cover / max(fwidth(cover), 1e-4) + 0.5, 0.0, 1.0) : 1.0;`,
        );
    };
    const shells = new THREE.Mesh(g, m);
    shells.frustumCulled = false;
    shells.receiveShadow = true;
    shells.raycast = () => {};
    skin.material = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false });
    skin.receiveShadow = false;
    skin.add(shells);
  }

  /** A lid's skin: the same streaks, painted flat. */
  static streaks() {
    const t = (tile ??= strands()).clone();
    t.repeat.set(0.55, 0.12);
    t.needsUpdate = true;
    return t;
  }
  color(root: string, tip: string) {
    this.u.uRoot.value.set(root);
    this.u.uTip.value.set(tip);
  }
  /** Radians: how far each ear drops to its side, and tips forward. */
  ears(l: number, lf: number, r: number, rf: number) {
    this.u.uEars.value.set(l, lf, r, rf);
  }

  /** The strands trail behind the body's own movement, on a spring. */
  update(dt: number, calm: boolean) {
    this.trail.update(dt, calm);
  }
}
