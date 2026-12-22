// @vitest-environment happy-dom
import { Box3, InstancedMesh, Mesh, type Object3D } from "three";
import { describe, expect, it } from "vitest";

import { ITEM_KINDS, itemDef, ITEMS } from "@/features/avatar/lib/engine/items";
import { settle } from "@/features/avatar/lib/engine/settle";
import { groundOf, SPACE_IDS, SPACES } from "@/features/avatar/lib/engine/spaces";

/**
 * The still shapes of a thing are drawn as one (settle.ts). A shape that moves
 * by itself must be marked `loose`, or it would stand still on the page while
 * everything else moves: here every thing is used and watched for a while.
 */
type Thing = {
  root: Object3D;
  tick?: (dt: number, time: number, night: number) => void;
  tap?: () => void;
};

const meshes = (root: Object3D) => {
  const found: Mesh[] = [];
  root.traverse((o) => o instanceof Mesh && found.push(o));
  return found;
};
/** Everything about a shape that its own code could change. */
const stateOf = (mesh: Mesh) => {
  mesh.updateMatrix();
  const { version } = mesh.geometry.getAttribute("position") as { version: number };
  return [
    ...mesh.matrix.elements,
    mesh.visible,
    mesh.geometry.id,
    version,
    (mesh.material as { id: number }).id,
  ].join();
};
/** Which would have been drawn together, going by what `settle` leaves in place. */
const joined = (root: Object3D) => {
  const before = meshes(root);
  const where = before.map((mesh) => mesh.parent);
  settle(root);
  return before.filter((mesh, i) => mesh.parent !== where[i]);
};

const things: [string, () => Thing][] = [
  ...ITEM_KINDS.map((kind): [string, () => Thing] => [kind, () => ITEMS[kind].make()]),
  ...SPACE_IDS.map((id): [string, () => Thing] => [
    `the ground of ${id}`,
    () => SPACES[id].ground(),
  ]),
];

describe.each(things)("%s", (_name, make) => {
  it("moves none of the shapes that are drawn together", () => {
    const thing = make();
    const all = meshes(thing.root);
    const before = all.map(stateOf);
    const moved = new Set<number>();
    for (let use = 0; use < 4; use += 1) {
      thing.tap?.();
      for (let step = 0; step < 20; step += 1) {
        thing.tick?.(0.05, use + step * 0.05, use % 2);
        all.forEach((mesh, i) => stateOf(mesh) !== before[i] && moved.add(i));
      }
    }
    const together = new Set(joined(thing.root));
    expect([...moved].filter((i) => together.has(all[i]))).toEqual([]);
  });

  it("keeps its size and every triangle", () => {
    const corners = (root: Object3D) =>
      meshes(root).reduce(
        (sum, { geometry: g }) => sum + (g.index?.count ?? g.getAttribute("position").count),
        0,
      );
    const [loose, whole] = [make().root, make().root];
    settle(whole);
    expect(corners(whole)).toBe(corners(loose));
    const [a, b] = [loose, whole].map((root) => new Box3().setFromObject(root, true));
    expect(a.min.distanceTo(b.min) + a.max.distanceTo(b.max)).toBeLessThan(1e-3);
  });
});

it("draws a full shelf in a few strokes, and still knows the moving ones", () => {
  expect(meshes(itemDef("shelf").make().root).length).toBeLessThan(15);
  expect(meshes(groundOf("garden").root).some((mesh) => mesh instanceof InstancedMesh)).toBe(true);
});
