// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

import { COMPANION_PET_GEOMETRY, PET_AWARE } from "@/shared/lib/consts";
import { PetAwareness, type PetRig } from "@/shared/lib/pet-motion";
import type { PetChannels, PetEnv, PetScene } from "@/shared/lib/types";

/**
 * What the greeting's pet notices between scenes
 * (shared/lib/pet-motion/awareness.ts): the suggestion, the send button and
 * the headline under the pointer, the caret, a pointer lingering close by. It
 * only drives the resting pet: anything that plays or comes first gets the
 * channels back.
 */
const rect = (left: number, top: number, width: number, height: number) =>
  ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
const REST: PetChannels = { face: null, gaze: null, head: null, blink: false, fx: null, state: null, still: false };

function setup() {
  document.body.innerHTML = `
    <div id="headline"></div>
    <div id="composer"><textarea></textarea><button data-pet-send></button><button id="other"></button></div>
    <div id="chips"><button>one</button><button>two</button></div>`;
  const $ = <T extends HTMLElement>(q: string) => document.querySelector<T>(q)!;
  const jolt = document.createElement("div");
  const running: { cancelled: boolean }[] = [];
  jolt.animate = vi.fn(() => {
    const a = { cancelled: false };
    running.push(a);
    return { cancel: () => (a.cancelled = true) } as unknown as Animation;
  });
  $("#headline").getBoundingClientRect = () => rect(300, 200, 300, 40);
  $("#chips button").getBoundingClientRect = () => rect(300, 400, 100, 30);
  const env: PetEnv = {
    root: document.createElement("div"),
    S: 100,
    geometry: COMPANION_PET_GEOMETRY,
    targets: { headline: $("#headline"), composer: $("#composer"), chips: $("#chips") },
    toStage: (x, y) => ({ x: x - 400, y: y - 50 }),
    part: () => jolt,
    prop: () => null,
  };
  const played: string[] = [];
  const rig = {
    base: { ...REST },
    busy: null as string | null,
    play: (scene: PetScene) => {
      played.push(scene.id);
      return Promise.resolve(true);
    },
  };
  let away = false;
  const pet = new PetAwareness(rig as unknown as PetRig, () => env, () => away);
  return { pet, rig, played, running, $, jolt, setAway: (v: boolean) => (away = v) };
}

let t: ReturnType<typeof setup>;
beforeEach(() => {
  t = setup();
});

describe("PetAwareness", () => {
  it("perks up at a suggestion and looks at it, once per suggestion", () => {
    const chip = t.$("#chips button");
    t.pet.move(1000, 350, 415, chip);
    t.pet.move(1050, 352, 415, chip);
    expect(t.played).toEqual(["perk"]);
    expect(t.rig.base.face).toBe("wide");
    expect(t.rig.base.gaze![1]).toBeGreaterThan(0.5);
  });

  it("grins and quivers over the send button only with a draft, and stops when it leaves", () => {
    const send = t.$("[data-pet-send]");
    t.pet.move(1000, 700, 330, send);
    expect(t.rig.base.face).toBe("tiny");
    expect(t.running).toHaveLength(0);

    t.$<HTMLTextAreaElement>("textarea").value = "hello";
    t.pet.move(1100, 701, 330, send);
    expect(t.rig.base.face).toBe("grin wide");
    expect(t.running).toHaveLength(1);
    t.pet.move(1200, 900, 800, document.body);
    expect(t.running[0].cancelled).toBe(true);
    // Another composer button is just a pointer nearby.
    t.pet.move(1300, 700, 330, t.$("#other"));
    expect(t.rig.base.face).toBeNull();
  });

  it("reads the headline under the pointer, found by its box", () => {
    t.pet.move(1000, 320, 220, document.body);
    expect(t.rig.base.face).toBe("wide tiny");
    expect(t.rig.base.head!.y).toBeGreaterThan(4);
  });

  it("follows the caret with a nod per key, for a moment", () => {
    const field = t.$<HTMLTextAreaElement>("textarea");
    field.value = "hi";
    t.pet.typed(1000, field);
    expect(t.jolt.animate).toHaveBeenCalledTimes(1);
    expect(t.rig.base.face).toBe("tiny");
    t.pet.update(1000 + PET_AWARE.typingFresh + 1);
    expect(t.rig.base).toEqual(REST);
  });

  it("gets curious when the pointer lingers close, and forgets it after a while", () => {
    t.pet.move(1000, 480, 90, document.body);
    expect(t.rig.base.face).toBeNull();
    expect(t.rig.base.head).not.toBeNull();
    t.pet.update(1000 + PET_AWARE.curiousAfter + 10);
    expect(t.rig.base.face).toBe("wide o");
    t.pet.update(1000 + PET_AWARE.pointerFresh + 10);
    expect(t.rig.base).toEqual(REST);
  });

  it("hands the pet back while something plays or comes first, and never writes over a sleeping state", () => {
    t.pet.move(1000, 320, 220, document.body);
    t.rig.busy = "bubble";
    t.pet.update(1100);
    expect(t.rig.base).toEqual(REST);
    t.pet.move(1200, 350, 415, t.$("#chips button"));
    expect(t.played).toEqual([]);

    t.rig.busy = null;
    t.setAway(true);
    t.rig.base = { ...REST, state: "sleeping" };
    t.pet.typed(1300, t.$<HTMLTextAreaElement>("textarea"));
    t.pet.focused(1300);
    t.pet.update(1400);
    expect(t.rig.base).toEqual({ ...REST, state: "sleeping" });
    expect(t.played).toEqual([]);
  });
});
