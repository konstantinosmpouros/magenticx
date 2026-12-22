// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import path from "node:path";
import { Color, PerspectiveCamera, Texture, Vector3 } from "three";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Avatar, CHARACTERS } from "@/features/avatar/lib/engine/avatar";
import { effectColors } from "@/features/avatar/lib/engine/effects";
import { LOOKS, type AvatarState } from "@/features/avatar/lib/engine/poses";
import { GLASSES, HATS } from "@/features/avatar/lib/engine/wardrobe";

/**
 * Every character, from its real model file, through everything it can do. The
 * four bodies do not have the same joints (Umbro has no mouth), and a pose that
 * asks for one that is missing stops the whole scene.
 */
const MODELS = path.resolve(__dirname, "../../magenticx/agentic_ui/src/features/avatar/models");

beforeEach(() => {
  vi.stubGlobal("fetch", async (request: Request | string) => {
    const name = String(typeof request === "string" ? request : request.url)
      .split("/")
      .pop()!;
    return new Response(new Uint8Array(readFileSync(path.join(MODELS, name))));
  });
});
afterEach(() => vi.unstubAllGlobals());

describe.each(CHARACTERS)("%s", (id) => {
  it("goes through every state, dressed, without missing a joint", async () => {
    Avatar.layers = 2;
    const avatar = await new Avatar(id, effectColors(new Color("#8a5cf6"))).load(
      `http://models.test/${id}.glb`,
      { texture: new Texture() },
    );
    const input = { level: 0.6, watch: new Vector3(1, 1, 4), camera: new PerspectiveCamera() };
    for (const state of Object.keys(LOOKS) as AvatarState[]) {
      avatar.setState(state);
      for (let frame = 0; frame < 40; frame += 1) avatar.update(1 / 20, { ...input, calm: false });
      avatar.update(1 / 20, { ...input, calm: true });
    }
    for (const hat of HATS) for (const glasses of GLASSES) avatar.wear({ hat, glasses, color: 1 });
    avatar.update(1 / 20, { ...input, calm: false });
    expect(avatar.node("body").visible).toBe(true);
  });
});
