/**
 * The Blender materials, repainted for the web by name. Colours of the bodies are the characters' own
 * (they are artwork); effects and the room take the app's theme tokens.
 */
import * as THREE from "three";

import { trailUniforms, type TrailUniforms } from "./trail";

const loader = new THREE.TextureLoader();

export function artwork(url: string): THREE.Texture {
  const tex = loader.load(url);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = false; // glTF UVs start at the top
  tex.anisotropy = 8;
  return tex;
}

/** The artwork every character carries in its orb; a theme change repaints them all. */
export type OrbArt = { texture: THREE.Texture };

/** The small orbs: the artwork as it is, seen from the front, glowing a little under a clear coat. */
function smallOrb(art: OrbArt) {
  return new THREE.MeshPhysicalMaterial({
    map: art.texture,
    emissiveMap: art.texture,
    emissive: 0xffffff,
    emissiveIntensity: 0.5,
    roughness: 0.2,
    clearcoat: 1,
    clearcoatRoughness: 0.12,
  });
}

/** The bodies' colours to choose from; the first is the character's own. */
export const BODY_COLORS = {
  umbro: ["#27324d", "#4c2b3a", "#2c4238", "#5a4c3e", "#2b2b32"],
  petro: ["#e9e4dc", "#c6d2d9", "#dcc0ae", "#b9c8b4", "#3a3d45"],
  lumo: ["#dfe1e4", "#e9dcc4", "#b5c6da", "#cab9cb", "#3c404a"],
  nubo: ["#b9c6da", "#eadfcd", "#dcb9b4", "#b4cdb9", "#8d8f9c"],
};

/** The second colour that goes with each of theirs: a hem, a lower half, the boots' soles. */
export const SECOND_COLORS = {
  umbro: ["#3d4f7d", "#7a4358", "#47695a", "#8a765f", "#4a4a55"],
  petro: ["#3b4354", "#2f4a5a", "#5c3b34", "#35493d", "#c9a878"],
  lumo: ["#50627f", "#8a6a48", "#2e4a6e", "#5d4766", "#c9a878"],
};
/** Where the second colour goes, by the point `q` of the body as it was sculpted (`k`: its size); x of the answer.
 *  y darkens (the inside of a hood, a neck). */
const MASKS: Record<string, { k: number; mask: string; cloth?: boolean }> = {
  "Petro shell": { k: 1.06, mask: "vec2(edge(0.79 - 0.12 * q.z - q.y), 0.0)" },
  "Petro fin": { k: 1.06, mask: "vec2(edge(0.75 - q.y), 0.0)" },
  "Lumo trunk": { k: 1.16, mask: "vec2(edge(-0.16 - q.z), edge(q.y - 0.7) * edge(q.z - 0.06))" },
  "Lumo boot": { k: 1.16, mask: "vec2(edge(0.045 - q.y), 0.0)" },
  "Umbro cloth": {
    k: 0.98,
    cloth: true,
    mask: "vec2(0.55 * clamp((0.32 - q.y) / 0.24, 0.0, 1.0), 1.0 - smoothstep(0.96, 1.06, length((q - vec3(0.0, 1.165, 0.36)) / vec3(0.235, 0.235, 0.3))))",
  },
  "Umbro sleeve": { k: 0.98, cloth: true, mask: "vec2(0.22, 0.0)" },
};

/** A body in two colours with a clean line between them. Cloth also hangs behind the movement and takes the carried orb's light. */
function twoTone(name: string) {
  const { k, mask, cloth } = MASKS[name],
    sway: TrailUniforms = trailUniforms();
  const u = {
    uMain: { value: new THREE.Color() },
    uSecond: { value: new THREE.Color() },
    uAt: { value: new THREE.Vector3() },
    uLit: { value: 0.5 },
    ...sway,
  };
  const m = cloth
    ? new THREE.MeshPhysicalMaterial({
        roughness: 0.92,
        sheen: 0.7,
        sheenRoughness: 0.5,
        sheenColor: "#8fa0cc",
      })
    : new THREE.MeshPhysicalMaterial({
        roughness: 0.36,
        clearcoat: 0.35,
        clearcoatRoughness: 0.15,
      });
  m.userData = { u, sway: cloth ? sway : null };
  m.customProgramCacheKey = () => name; // same code, another mask: three.js must not share the program
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, u);
    s.vertexShader = s.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vQ; uniform vec3 uAt, uWind; uniform float uSpin, uTime;",
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
        vQ = (position + uAt) / ${k.toFixed(2)};
        ${
          name === "Umbro cloth"
            ? `
        float loose = smoothstep(0.85, 0.05, vQ.y), tip = smoothstep(1.42, 1.62, vQ.y) * smoothstep(-0.15, -0.55, vQ.z);
        vec3 lag = uWind + uSpin * vec3(position.z, 0.0, -position.x);
        lag += 0.09 * vec3(sin(uTime * 1.5 + position.y * 4.0 + position.z * 3.0), 0.0, cos(uTime * 1.2 + position.x * 4.0));
        transformed += loose * loose * lag * vec3(0.22, 0.05, 0.22) + tip * lag * vec3(0.3, 0.12, 0.2);`
            : ""
        }`,
      );
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        varying vec3 vQ; uniform vec3 uMain, uSecond; uniform float uLit;
        float edge(float x) { return clamp(x / max(fwidth(x), 1e-5) + 0.5, 0.0, 1.0); }`,
      )
      .replace(
        "#include <map_fragment>",
        `
        vec3 q = vQ; vec2 zone = ${mask};
        diffuseColor.rgb = mix(uMain, uSecond, zone.x); diffuseColor.rgb = mix(diffuseColor.rgb, ${cloth ? "uMain * 0.16" : "vec3(0.017, 0.019, 0.028)"}, zone.y);
        ${cloth ? "float weave = sin(q.x * 420.0) * sin(q.y * 420.0) * sin(q.z * 420.0); diffuseColor.rgb *= 1.0 + 0.14 * weave * (1.0 - smoothstep(0.3, 1.2, fwidth(q.y) * 420.0));" : ""}`,
      )
      .replace(
        "#include <emissivemap_fragment>",
        cloth
          ? "float near = 1.0 - smoothstep(0.05, 0.42, distance(q, vec3(0.0, 0.75, 0.44))); totalEmissiveRadiance += vec3(0.16, 0.17, 0.5) * near * near * uLit;"
          : "",
      );
  };
  return m;
}
/** Dress a character's two-toned parts. */
export function tint(m: THREE.Material, main: string, second: string) {
  const u = m.userData.u as
      { uMain: { value: THREE.Color }; uSecond: { value: THREE.Color } } | undefined,
    std = m as THREE.MeshStandardMaterial;
  if (u) {
    u.uMain.value.set(main);
    u.uSecond.value.set(second);
  }
  if (m.name === "Main") std.color.set(main);
  if (m.name === "Second") std.color.set(second);
}

/** The dark of the fur, by the strands' roots, for each of Nubo's colours. */
export const FUR_ROOTS = ["#2b3550", "#6b5540", "#5e3540", "#2c4a3c", "#1b1c24"];

/**
 * Nubo's eyes: a ball of dark glass with a thin lit ring round the pupil and one small light in it.
 * `gazeOf` turns the look without turning the ball, so the room's reflections stay where they are.
 */
function eyeGlass() {
  const m = new THREE.MeshPhysicalMaterial({
    color: "#ffffff",
    emissive: 0xffffff,
    roughness: 0.16,
    clearcoat: 1,
    clearcoatRoughness: 0.02,
  });
  const gaze = (m.userData.gaze = { value: new THREE.Vector2() });
  m.onBeforeCompile = (s) => {
    s.uniforms.uGaze = gaze;
    s.vertexShader = s.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vBall;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvBall = position;");
    s.fragmentShader = s.fragmentShader
      .replace(
        "#include <common>",
        "#include <common>\nvarying vec3 vBall; uniform vec2 uGaze; vec3 iris;",
      )
      .replace(
        "#include <map_fragment>",
        `
        vec3 q = normalize(vBall); float r = length(cross(q, normalize(vec3(uGaze * vec2(0.3, 0.24), 1.0))));
        float ring = smoothstep(0.62, 0.67, r) * (1.0 - smoothstep(0.7, 0.82, r));
        iris = mix(vec3(0.002, 0.002, 0.004), mix(vec3(0.13, 0.24, 0.58), vec3(0.012, 0.021, 0.08), smoothstep(0.68, 0.82, r)), ring);
        iris += vec3(0.9, 0.95, 1.0) * (1.0 - smoothstep(0.11, 0.15, distance(q, normalize(vec3(-0.3, 0.42, 0.85)))));
        diffuseColor.rgb = iris;`,
      )
      .replace("#include <emissivemap_fragment>", "totalEmissiveRadiance = iris * 0.55;");
  };
  return m;
}
export const gazeOf = (m: THREE.Material) => (m.userData.gaze as { value: THREE.Vector2 }).value;

export function paint(name: string, art?: OrbArt): THREE.Material {
  const m = make(name, art!);
  m.name = name;
  return m;
}
function make(name: string, art: OrbArt): THREE.Material {
  const glow = (color: string, power: number) =>
    new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: power,
      roughness: 0.4,
    });
  if (name in MASKS) return twoTone(name);
  switch (name) {
    case "Main":
      return new THREE.MeshPhysicalMaterial({
        roughness: 0.36,
        clearcoat: 0.35,
        clearcoatRoughness: 0.15,
      });
    case "Second":
      return new THREE.MeshPhysicalMaterial({
        roughness: 0.4,
        clearcoat: 0.3,
        clearcoatRoughness: 0.2,
      });
    case "Night":
      return new THREE.MeshStandardMaterial({ color: "#0b0d16", roughness: 0.95 });
    case "Gold":
      return new THREE.MeshStandardMaterial({ color: "#d9b98a", metalness: 0.9, roughness: 0.28 });
    case "Eye cool":
      return glow("#e4f3ff", 1);
    case "Eye warm":
      return glow("#fff0cf", 1);
    case "Hover":
      return glow("#9cc2ff", 1.4);
    case "Joint":
      return new THREE.MeshStandardMaterial({ color: "#2a2a36", roughness: 0.45 });
    case "Visor":
      return new THREE.MeshPhysicalMaterial({
        color: "#07070d",
        roughness: 0.34,
        clearcoat: 0.35,
        clearcoatRoughness: 0.3,
        envMapIntensity: 0.6,
      }); /* soft: a sharp highlight reads as a third eye */
    case "Eye glass":
      return eyeGlass();
    case "Lid":
      return new THREE.MeshStandardMaterial({
        color: "#4a5672",
        roughness: 0.95,
        side: THREE.DoubleSide,
      });
    case "Foot":
      return new THREE.MeshStandardMaterial({ color: "#2a3247", roughness: 0.6 });
    case "Mouth":
      return new THREE.MeshStandardMaterial({ color: "#140d18", roughness: 0.5 });
    default:
      return smallOrb(art);
  }
}
