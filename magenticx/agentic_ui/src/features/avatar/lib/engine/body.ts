/**
 * One of them put together: fur, two feet, two small arms and a face, each part on a joint the poses move.
 * Joints ending in _l are on the left of the picture. Everything is made here; nothing is loaded.
 */
import * as THREE from "three";

import { COATS, FLUFFS, type CharacterId } from "./fluffs";
import { EYE, Fur } from "./fur";
import { front, PLANS, SIZE, type Plan } from "./shapes";

/** Where the body leans from: low, so it rocks like something round. */
const PIVOT = 0.12;
const AHEAD = new THREE.Vector3(0, 0, 1);

/** A dark wet eye: a little coloured light gathered at the bottom, and two sparks that stay where the light is. */
function eyeOf(light: string) {
  const gaze = { value: new THREE.Vector2() },
    glow = { value: new THREE.Color(light) };
  const m = new THREE.MeshPhysicalMaterial({
    color: "#ffffff",
    emissive: 0xffffff,
    roughness: 0.3,
    clearcoat: 0.5,
    clearcoatRoughness: 0.1,
    envMapIntensity: 0.12,
  });
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, { uGaze: gaze, uGlow: glow });
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBall;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBall = position;");
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vBall; uniform vec2 uGaze; uniform vec3 uGlow; vec3 lit;",
      )
      .replace(
        "#include <map_fragment>",
        `
        vec3 q = normalize(vBall);
        lit = uGlow * 0.85 * (1.0 - smoothstep(0.08, 0.6, distance(q, normalize(vec3(uGaze.x * 0.3, -0.44 + uGaze.y * 0.25, 0.9)))));
        float a = distance(q.xy, vec2(-0.3, 0.42)), b = distance(q.xy, vec2(0.34, -0.3));
        lit = mix(lit, vec3(1.0), 1.0 - smoothstep(0.22, 0.25, a)); lit = mix(lit, vec3(1.0), 0.95 * (1.0 - smoothstep(0.1, 0.13, b)));
        diffuseColor.rgb = vec3(0.004, 0.003, 0.008);`,
      )
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = lit;");
  };
  return { m, gaze };
}

export class Body {
  readonly root = new THREE.Group();
  readonly joints = new Map<string, THREE.Object3D>();
  readonly fur: Fur;
  readonly plan: Plan;
  /** Where the eyes look: -1..1 each way. */
  readonly gaze: THREE.Vector2;

  constructor(id: CharacterId, layers: number) {
    const { shape } = FLUFFS[id],
      coat = COATS[FLUFFS[id].coat],
      dark = "dark" in coat,
      plan = (this.plan = PLANS[shape]);
    this.fur = new Fur(shape, coat, layers);
    const lean = this.joint("lean", this.root, 0, PIVOT, 0),
      high = plan.eyes * SIZE;
    this.fur.body.position.y = -PIVOT;
    this.joint("body", lean, 0, 0, 0).add(this.fur.body);

    const clay = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color(coat.low).lerp(new THREE.Color(coat.mid), 0.3).multiplyScalar(0.8),
        roughness: 0.6,
        sheen: 0.5,
        sheenColor: new THREE.Color(coat.high),
      }),
      ink = new THREE.MeshStandardMaterial({
        color: dark ? "#f2efff" : "#1d1224",
        roughness: 0.4,
      }),
      { m: glass, gaze } = eyeOf(coat.eye),
      ball = new THREE.SphereGeometry(1, 32, 24);
    this.gaze = gaze.value;

    for (const [side, s] of [
      ["l", -1],
      ["r", 1],
    ] as const) {
      const foot = new THREE.Mesh(ball, clay);
      foot.scale.set(0.1 * SIZE, 0.062 * SIZE, 0.125 * SIZE);
      foot.castShadow = foot.receiveShadow = true;
      this.joint(`foot_${side}`, this.root, s * 0.15 * SIZE, 0.055 * SIZE, 0.12 * SIZE).add(foot);

      if (!plan.crown.across)
        this.joint(
          `shoulder_${side}`,
          lean,
          s * plan.arm.x * SIZE,
          plan.arm.y * SIZE - PIVOT,
          0.07 * SIZE,
        ).add(this.fur.arm());

      // the eye, turned with the surface it sits on
      const { at, n } = front(shape, s * EYE.x * SIZE, high),
        r = EYE.r * SIZE,
        eye = new THREE.Mesh(ball, glass);
      eye.scale.set(r * 0.94, r * 1.06, r * 0.44);
      eye.quaternion.setFromUnitVectors(AHEAD, n);
      this.joint(`eye_${side}`, lean, at.x, at.y - PIVOT, at.z).add(eye);

      // the same eye shut, as a line: a smile one way up, asleep the other
      const w = 0.074;
      this.line(shape, `arc_${side}`, lean, ink, 0.0125, s * EYE.x, plan.eyes, (k) => [
        w * Math.sin(k * 1.15),
        w * Math.cos(k * 1.15) - 0.042,
      ]);
      this.line(shape, `brow_${side}`, lean, ink, 0.0105, s * EYE.x, plan.eyes + 0.165, (k) => [
        0.05 * k,
        0.014 * (1 - k * k),
      ]);
    }

    this.line(shape, "smile", lean, ink, 0.0098, 0, plan.eyes - EYE.mouth - 0.012, (k) => [
      0.045 * k,
      0.0125 - 0.025 * (1 - k * k),
    ]);
    // open, it is flat on top and round below
    const lips = front(shape, 0, (plan.eyes - EYE.mouth) * SIZE),
      lip = new THREE.Shape();
    lip.moveTo(-1, 0.42).quadraticCurveTo(0, 0.3, 1, 0.42);
    lip
      .bezierCurveTo(1.02, -0.45, 0.55, -1, 0, -1)
      .bezierCurveTo(-0.55, -1, -1.02, -0.45, -1, 0.42);
    const mouth = new THREE.Mesh(
      new THREE.ExtrudeGeometry(lip, {
        depth: 0.3,
        bevelEnabled: true,
        bevelSize: 0.12,
        bevelThickness: 0.2,
        bevelSegments: 4,
        curveSegments: 20,
      }),
      new THREE.MeshStandardMaterial({ color: "#5e1730", roughness: 0.45 }),
    );
    mouth.scale.set(0.047 * SIZE, 0.047 * SIZE, 0.035 * SIZE);
    mouth.quaternion.setFromUnitVectors(AHEAD, lips.n);
    this.joint("mouth", lean, 0, lips.at.y - PIVOT, lips.at.z).add(mouth);
  }

  private joint(name: string, on: THREE.Object3D, x: number, y: number, z: number) {
    const o = new THREE.Group();
    o.name = name;
    o.position.set(x, y, z);
    on.add(o);
    this.joints.set(name, o);
    return o;
  }

  /** A drawn line that follows the skin, just over its short fur. `f`: -1..1 to a point, in the shapes' own measure. */
  private line(
    shape: keyof typeof PLANS,
    name: string,
    on: THREE.Object3D,
    ink: THREE.Material,
    thick: number,
    x: number,
    y: number,
    f: (k: number) => [number, number],
  ) {
    const mid = front(shape, x * SIZE, y * SIZE).at,
      over = name === "smile" ? 0.018 : name.startsWith("arc") ? 0.03 : 0.055;
    const points = Array.from({ length: 13 }, (_, i) => {
      const [dx, dy] = f(i / 6 - 1),
        { at, n } = front(shape, (x + dx) * SIZE, (y + dy) * SIZE);
      return at.addScaledVector(n, over * SIZE).sub(mid);
    });
    const r = thick * SIZE,
      tube = new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(points), 24, r, 10),
        ink,
      ),
      end = new THREE.SphereGeometry(r, 12, 10);
    for (const p of [points[0], points[12]]) {
      const cap = new THREE.Mesh(end, ink);
      cap.position.copy(p);
      tube.add(cap);
    }
    this.joint(name, on, mid.x, mid.y - PIVOT, mid.z).add(tube);
  }
}
