// @vitest-environment happy-dom
import { existsSync } from "node:fs";
import path from "node:path";
import { Color, PerspectiveCamera, Vector3 } from "three";
import { describe, expect, it } from "vitest";

import { Avatar } from "@/features/avatar/lib/engine/avatar";
import { effectColors } from "@/features/avatar/lib/engine/effects";
import { CHARACTERS, FLUFFS, SHAPES } from "@/features/avatar/lib/engine/fluffs";
import { LOOKS, type AvatarState } from "@/features/avatar/lib/engine/poses";
import { front, PLANS, SIZE, skinOf } from "@/features/avatar/lib/engine/shapes";
import { GLASSES, HATS } from "@/features/avatar/lib/engine/wardrobe";

/**
 * Every character through everything it can do. The bodies do not have the
 * same joints (a star has no arms of its own), and a pose that asks for one
 * that is missing stops the whole scene.
 */
const PICTURES = path.resolve(__dirname, "../../magenticx/agentic_ui/src/features/avatar/pictures");

describe.each(CHARACTERS.map((id) => [id]))("%s", (id) => {
  it("goes through every state, dressed, without missing a joint", () => {
    Avatar.layers = 2;
    const avatar = new Avatar(id, effectColors(new Color("#8a5cf6")));
    const input = { level: 0.6, watch: new Vector3(1, 1, 4), camera: new PerspectiveCamera() };
    for (const state of Object.keys(LOOKS) as AvatarState[]) {
      avatar.setState(state);
      for (let frame = 0; frame < 40; frame += 1) avatar.update(1 / 20, { ...input, calm: false });
      avatar.update(1 / 20, { ...input, calm: true });
      // it always has a face: eyes or their closed line
      expect(avatar.node("eye_l").visible || avatar.node("arc_l").visible).toBe(true);
    }
    for (const hat of HATS) for (const glasses of GLASSES) avatar.wear({ hat, glasses });
    avatar.update(1 / 20, { ...input, calm: false });
    expect(avatar.node("body").visible).toBe(true);
  });

  it("has a portrait for the picker", () => {
    expect(existsSync(path.join(PICTURES, `${id}.webp`))).toBe(true);
  });
});

it("has nobody twice", () => {
  const looks = CHARACTERS.map((id) => `${FLUFFS[id].shape} ${FLUFFS[id].coat}`);
  expect(new Set(looks).size).toBe(CHARACTERS.length);
});

describe.each(SHAPES.map((id) => [id]))("the shape %s", (id) => {
  it("is a whole skin standing on the ground, with a face in front", () => {
    const skin = skinOf(id);
    expect([...skin.getAttribute("position").array].every(Number.isFinite)).toBe(true);
    const { min, max } = skin.boundingBox!;
    expect(min.y).toBeGreaterThan(0);
    expect(min.y).toBeLessThan(0.15 * SIZE);
    expect(max.y).toBeCloseTo(PLANS[id].top * SIZE, 0);
    const eye = front(id, 0.158 * SIZE, PLANS[id].eyes * SIZE);
    expect(eye.at.z).toBeGreaterThan(0.2 * SIZE);
    expect(eye.n.z).toBeGreaterThan(0.6);
  });
});
