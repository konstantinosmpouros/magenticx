/**
 * Fur: the same skin drawn many times, each layer a little further out and keeping only the dots where a
 * strand is. One draw call. What stands on the crown bends, and the strands lag behind the body, here in
 * the vertex shader, so moving fur costs nothing extra. Everyone shares one program; a coat is only numbers.
 * Written from scratch: three.js ships no fur.
 */
import * as THREE from "three";

import type { Coat, ShapeId } from "./fluffs";
import { front, PLANS, SIZE, skinOf } from "./shapes";
import { Trail, trailUniforms } from "./trail";

/** A tile of strands: how close to a strand's middle, its height, its shade, and a slow wave for the clumps. */
function strands(size = 512, n = 58): THREE.DataTexture {
  const data = new Uint8Array(size * size * 4),
    cell = size / n;
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const dots = Array.from({ length: n * n }, () => [rnd(), rnd(), 0.45 + 0.55 * rnd(), rnd()]);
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

/** The eyes as they were drawn: how far from the middle, and their size. The mouth is this far under them. */
export const EYE = { x: 0.158, r: 0.102, mouth: 0.1 };
const smooth = THREE.MathUtils.smoothstep;

/** What the fur knows at each point of a skin: how long it is, how high on the body, how much a part of the
 *  paler face, and how much it bends with the crown (- to the left, + to the right). */
function plant(
  skin: THREE.BufferGeometry,
  layers: number,
  at: (v: THREE.Vector3) => [long: number, tone: number, pale: number, bend: number],
) {
  const pos = skin.getAttribute("position"),
    fur = new Float32Array(pos.count * 4),
    v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) fur.set(at(v.fromBufferAttribute(pos, i)), i * 4);
  const g = new THREE.InstancedBufferGeometry();
  g.index = skin.index;
  g.setAttribute("position", pos);
  g.setAttribute("normal", skin.getAttribute("normal"));
  g.setAttribute("aFur", new THREE.BufferAttribute(fur, 4));
  g.instanceCount = layers;
  return g;
}

const bodies = new Map<string, THREE.BufferGeometry>();
function bodyFur(id: ShapeId, layers: number) {
  const key = `${id} ${layers}`,
    known = bodies.get(key);
  if (known) return known;
  const { eyes, crown, top } = PLANS[id],
    eye = front(id, EYE.x * SIZE, eyes * SIZE).at,
    lips = front(id, 0, (eyes - EYE.mouth) * SIZE).at,
    nose = front(id, 0, (eyes - 0.03) * SIZE).at;
  const g = plant(skinOf(id), layers, (v) => {
    const x = Math.abs(v.x),
      up = v.y / SIZE;
    // short on the face, none under the eyes and the lips
    let long = THREE.MathUtils.clamp(0.8 + 0.35 * (up - 0.2), 0.8, 1.1);
    if (v.z > 0) {
      const face = Math.hypot((x / 0.36) * 1, (v.y - nose.y) / 0.24) / SIZE;
      long *= 1 - 0.5 * (1 - smooth(face, 0.7, 1.5));
      const ring = Math.hypot((x - eye.x) / 0.95, (v.y - eye.y) / 1.08, (v.z - eye.z) * 0.6);
      long *= 0.05 + 0.95 * smooth(ring, EYE.r * SIZE, (EYE.r + 0.075) * SIZE);
      const lip = Math.hypot(v.x / 1.5, v.y - lips.y + 0.012) / SIZE;
      long *= 0.12 + 0.88 * smooth(lip, 0.02, 0.085);
    }
    const pale = 0.4 * (1 - smooth(v.distanceTo(nose) / SIZE, 0.13, 0.4));
    const bend = crown.across
      ? Math.sign(v.x) * smooth(x / SIZE, crown.side, 0.52) * smooth(up, 0.42, 0.58)
      : crown.side
        ? Math.sign(v.x) *
          smooth(up, crown.from, top) *
          smooth(x / SIZE, crown.side * 0.3, crown.side * 0.75)
        : smooth(up, crown.from, top);
    return [long, up, pale, bend];
  });
  bodies.set(key, g);
  return g;
}

const VERTEX = /* glsl */ `
  attribute vec4 aFur;
  uniform float uLayers, uLength, uTime, uSpin, uBrim; uniform vec3 uWind, uHinge; uniform vec4 uCrown;
  varying float vH, vTone, vPale; varying vec3 vBase, vFace;
  mat3 crownTurn() {
    vec2 e = (aFur.w < 0.0 ? uCrown.xy : uCrown.zw) * abs(aFur.w);
    float s = aFur.w < 0.0 ? 1.0 : -1.0, a = e.x * s, c = cos(a), d = sin(a), g = cos(e.y), h = sin(e.y);
    return mat3(c, d, 0.0, -d, c, 0.0, 0.0, 0.0, 1.0) * mat3(1.0, 0.0, 0.0, 0.0, g, h, 0.0, -h, g);
  }`;

export class Fur {
  private u = {
    uLayers: { value: 32 },
    uLength: { value: 0.12 },
    ...trailUniforms(),
    uCrown: { value: new THREE.Vector4() },
    uHinge: { value: new THREE.Vector3() },
    uBrim: { value: 99 },
    uTile: { value: (tile ??= strands()) },
    uLow: { value: new THREE.Color() },
    uMid: { value: new THREE.Color() },
    uHigh: { value: new THREE.Color() },
  };
  private trail: Trail;
  private paint: THREE.MeshStandardMaterial;
  /** The skin under it: what you can touch, and the shadow. */
  readonly body: THREE.Mesh;

  constructor(
    private shape: ShapeId,
    coat: Coat,
    private layers: number,
  ) {
    const { crown } = PLANS[shape];
    this.u.uLayers.value = layers;
    this.u.uHinge.value.set(crown.side * SIZE, crown.from * SIZE, 0);
    this.u.uLow.value.set(coat.low);
    this.u.uMid.value.set(coat.mid);
    this.u.uHigh.value.set(coat.high);
    // a dark coat keeps its shape at night too
    if (coat.dark)
      for (const c of [this.u.uLow, this.u.uMid]) c.value.lerp(this.u.uHigh.value, 0.16);
    this.paint = this.material();
    this.body = this.dress(skinOf(shape), bodyFur(shape, layers));
    this.trail = new Trail(this.body, 0.6, this.u);
  }

  /** A small furry arm, hanging from its hinge. */
  arm(): THREE.Mesh {
    const skin = new THREE.SphereGeometry(1, 28, 20);
    skin.scale(0.085 * SIZE, 0.125 * SIZE, 0.09 * SIZE).translate(0, -0.085 * SIZE, 0);
    const y = PLANS[this.shape].arm.y;
    return this.dress(
      skin,
      plant(skin, this.layers, (v) => [0.75, y + (0.5 * v.y) / SIZE, 0, 0]),
    );
  }

  private dress(skin: THREE.BufferGeometry, fur: THREE.BufferGeometry) {
    const under = new THREE.Mesh(
      skin,
      new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }),
    );
    under.castShadow = true;
    const shells = new THREE.Mesh(fur, this.paint);
    shells.frustumCulled = false;
    shells.receiveShadow = true;
    shells.raycast = () => {};
    under.add(shells);
    return under;
  }

  private material() {
    const m = new THREE.MeshStandardMaterial({ roughness: 0.85, alphaToCoverage: true });
    m.onBeforeCompile = (s) => {
      Object.assign(s.uniforms, this.u);
      s.vertexShader = s.vertexShader
        .replace("#include <common>", `#include <common>\n${VERTEX}`)
        .replace(
          "#include <beginnormal_vertex>",
          "#include <beginnormal_vertex>\nmat3 bend = crownTurn(); objectNormal = bend * objectNormal;",
        )
        .replace(
          "#include <begin_vertex>",
          /* glsl */ `
          vH = 1.0 - float(gl_InstanceID) / (uLayers - 1.0); // the outer layers first: they hide the inner ones
          vBase = position; vFace = normal; vTone = aFur.y; vPale = aFur.z;
          vec3 hinge = vec3(aFur.w < 0.0 ? -uHinge.x : uHinge.x, uHinge.yz);
          vec3 transformed = aFur.w == 0.0 ? position : bend * (position - hinge) + hinge;
          float reach = uLength * aFur.x * (1.0 - 0.9 * smoothstep(uBrim - 0.09, uBrim, transformed.y)); // pressed down by a hat
          transformed.y = min(transformed.y, uBrim + 0.1 * (transformed.y - uBrim)); // and folded inside it
          vec3 down = vec3(0.0, -1.0, 0.0); down -= objectNormal * dot(down, objectNormal);
          vec3 lag = uWind + uSpin * vec3(position.z, 0.0, -position.x);
          lag += 0.05 * vec3(sin(uTime * 1.3 + position.y * 5.0 + position.x * 3.0), 0.0, cos(uTime * 1.1 + position.x * 4.0));
          lag -= objectNormal * min(0.0, dot(lag, objectNormal)); // never into the body
          transformed += reach * (objectNormal * (vH - 0.25 * vH * vH) + down * vH * vH * 0.8 + lag * vH * vH);`,
        );
      s.fragmentShader = s.fragmentShader
        .replace(
          "#include <common>",
          `#include <common>
          uniform sampler2D uTile; uniform vec3 uLow, uMid, uHigh; varying float vH, vTone, vPale; varying vec3 vBase, vFace;
          vec4 dots(float k) { vec3 w = pow(abs(vFace), vec3(7.0)); w /= w.x + w.y + w.z; vec3 q = vBase * k + 0.012 * sin(vBase.yzx * 23.0) + 0.02 * sin(vBase.zxy * 7.0); // no rows
            vec2 lie = vec2(1.0, 0.42); // the strands lie down, so each one is seen lengthwise
            return texture2D(uTile, q.zy * lie) * w.x + texture2D(uTile, q.xz * 0.7) * w.y + texture2D(uTile, q.xy * lie) * w.z; }`,
        )
        .replace(
          "#include <map_fragment>",
          /* glsl */ `
          vec4 hair = dots(1.15), lock = dots(0.36); float clump = clamp(0.95 * lock.r + 0.35 * lock.a, 0.0, 1.0);
          float tall = (0.7 + 0.3 * hair.g) * (0.5 + 0.62 * clump);
          float cover = hair.r + 0.06 - 0.74 * vH / tall; // thick at the root, a point at the tip
          if (vH > 0.02 && cover < 0.0) discard;
          vec3 coat = mix(mix(uLow, uMid, smoothstep(0.06, 0.52, vTone)), uHigh, 0.62 * smoothstep(0.5, 1.1, vTone));
          coat = mix(coat, uHigh, vPale);
          // the roots, and the gaps between the tufts, are in the shade and take a deeper colour
          float shade = smoothstep(0.0, 0.75, vH) * (0.55 + 0.45 * clump);
          diffuseColor.rgb = pow(coat, vec3(1.75 - 0.5 * shade)) * mix(0.4, 0.84, shade) * (0.9 + 0.14 * hair.b);
          diffuseColor.a = vH > 0.02 ? clamp(cover / max(fwidth(cover), 1e-4) + 0.5, 0.0, 1.0) : 1.0;`,
        );
    };
    return m;
  }

  /** Radians: how far each side of the crown drops, and tips forward. A single one takes the right's. */
  crown(l: number, lf: number, r: number, rf: number) {
    this.u.uCrown.value.set(l, lf, r, rf);
  }
  /** What stands above this height folds down, inside a hat; null: nothing does. */
  fold(brim: number | null) {
    this.u.uBrim.value = brim ?? 99;
  }
  /** The strands trail behind the body's own movement, on a spring. */
  update(dt: number, calm: boolean) {
    this.trail.update(dt, calm);
  }
}
