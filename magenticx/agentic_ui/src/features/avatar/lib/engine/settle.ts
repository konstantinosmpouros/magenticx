/**
 * Things are built from many small shapes, and every shape is one more order to the graphics card, twice
 * with its shadow. Once built, the shapes of one part that share a paint become a single one: the picture
 * is the same, with about half the orders. A shape that moves by itself is marked `loose` where it is
 * made; tests/agentic_ui/avatar-settle.test.ts finds one that was forgotten.
 */
import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/** It moves or changes on its own, apart from the group it is in. */
export function loose<T extends THREE.Object3D>(o: T): T {
  o.userData.loose = true;
  return o;
}

/** The shapes of `root` drawn together where they can be. For a thing just built, before it is used. */
export function settle(root: THREE.Object3D) {
  const parts: THREE.Object3D[] = [];
  root.traverse((o) => parts.push(o));
  for (const part of parts) {
    const alike = new Map<string, THREE.Mesh[]>();
    for (const o of part.children) {
      if (!(o instanceof THREE.Mesh) || o instanceof THREE.InstancedMesh) continue;
      if (o.userData.loose || o.children.length || Array.isArray(o.material)) continue;
      const key = `${o.material.id} ${o.castShadow} ${o.receiveShadow}`;
      alike.set(key, [...(alike.get(key) ?? []), o]);
    }
    for (const list of alike.values()) {
      if (list.length < 2) continue;
      const whole = mergeGeometries(list.map(placed));
      if (!whole) continue;
      const [first] = list,
        one = new THREE.Mesh(whole, first.material);
      one.castShadow = first.castShadow;
      one.receiveShadow = first.receiveShadow;
      part.remove(...list);
      part.add(one);
    }
  }
  return root;
}

/** A shape's geometry where it stands in its part, in the one form they all share. */
function placed(mesh: THREE.Mesh) {
  mesh.updateMatrix();
  const { geometry: from } = mesh,
    g = new THREE.BufferGeometry(),
    count = from.getAttribute("position").count;
  for (const name of ["position", "normal"]) g.setAttribute(name, from.getAttribute(name).clone());
  g.setIndex(from.index ? from.index.clone() : Array.from({ length: count }, (_, i) => i));
  return g.applyMatrix4(mesh.matrix);
}
