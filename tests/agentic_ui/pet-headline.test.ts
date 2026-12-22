// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

import { COMPANION_PET_GEOMETRY } from "@/shared/lib/consts";
import { GREETING_SCENES } from "@/shared/lib/pet-motion";
import { hideAndSeek, hopWords, letterPlay, peekHeadline } from "@/shared/lib/pet-motion/scenes-headline";
import { peekChip } from "@/shared/lib/pet-motion/scenes-hiding";
import { juggleStop, tipLetter } from "@/shared/lib/pet-motion/scenes-letters";
import type { PetEnv } from "@/shared/lib/types";

/**
 * The letter games (shared/lib/pet-motion/scenes-letters.ts) play with the
 * greeting's headline, which SplitText renders as `[data-split-char]` spans
 * under an aria-label. They may only borrow inline styles (a transform
 * origin, a stacking order, the headline's overflow) and must give them all
 * back: the headline ends exactly as it started, its text and label intact.
 * Without a headline a scene is skipped.
 */

/** The greeting's headline as SplitText renders it, inside the target wrapper. */
function headline(text: string) {
  const target = document.createElement("div");
  const h2 = document.createElement("h2");
  h2.setAttribute("aria-label", text);
  h2.style.overflow = "hidden";
  text.split(" ").forEach((word, i) => {
    if (i > 0) h2.append(" ");
    const w = document.createElement("span");
    w.setAttribute("aria-hidden", "true");
    for (const ch of Array.from(word)) {
      const c = document.createElement("span");
      c.dataset.splitChar = "";
      c.textContent = ch;
      w.append(c);
    }
    h2.append(w);
  });
  target.append(h2);
  document.body.append(target);
  return { target, h2 };
}

function env(target: HTMLElement | null): PetEnv {
  const root = document.createElement("div");
  return {
    root,
    S: 144,
    geometry: COMPANION_PET_GEOMETRY,
    targets: { headline: target, composer: null },
    toStage: (x, y) => ({ x, y }),
    part: () => null,
    prop: () => null,
  };
}

/** Every inline style on the headline and its characters, to compare before and after. */
const snapshot = (h2: HTMLElement) => [h2.getAttribute("style") ?? "", ...[...h2.querySelectorAll("span")].map((s) => s.getAttribute("style") ?? "")];

describe("letter games leave the headline exactly as it was", () => {
  it("tip a letter: borrows the letter's origin and the headline's overflow, then gives them back", () => {
    const { target, h2 } = headline("New chat — new ideas.");
    const before = snapshot(h2);
    const plan = tipLetter.make(env(target));
    expect(plan).not.toBeNull();
    const first = h2.querySelector<HTMLElement>("[data-split-char]")!;
    expect(first.style.transformOrigin).toBe("0% 82%");
    // The letter falls outside the headline's box: it must not be clipped meanwhile.
    expect(h2.style.overflow).toBe("visible");
    plan!.cleanup!();
    expect(snapshot(h2)).toEqual(before);
    expect(h2.textContent).toBe("New chat — new ideas.");
    expect(h2.getAttribute("aria-label")).toBe("New chat — new ideas.");
    target.remove();
  });

  it("juggle the full stop: lifts the stop above the pet while it plays, then restores everything", () => {
    const { target, h2 } = headline("Ready when you are.");
    const before = snapshot(h2);
    const plan = juggleStop.make(env(target));
    expect(plan).not.toBeNull();
    const stop = [...h2.querySelectorAll<HTMLElement>("[data-split-char]")].at(-1)!;
    expect(stop.textContent).toBe(".");
    expect(stop.style.zIndex).toBe("4");
    plan!.cleanup!();
    expect(snapshot(h2)).toEqual(before);
    expect(h2.textContent).toBe("Ready when you are.");
    target.remove();
  });

  it("juggles the last letter when the greeting has no full stop, and gives it back too", () => {
    const { target, h2 } = headline("Ready when you are");
    const before = snapshot(h2);
    const plan = juggleStop.make(env(target))!;
    expect([...h2.querySelectorAll<HTMLElement>("[data-split-char]")].at(-1)!.style.zIndex).toBe("4");
    plan.cleanup!();
    expect(snapshot(h2)).toEqual(before);
    target.remove();
  });

  it("skips both games without a headline", () => {
    expect(tipLetter.make(env(null))).toBeNull();
    expect(juggleStop.make(env(null))).toBeNull();
  });
});

describe("the scenes around the headline", () => {
  afterEach(() => vi.restoreAllMocks());

  it("letter play: picks the last i, or a letter of the last word, and gives its styles back", () => {
    for (const [text, letter] of [["New chat — new ideas.", "i"], ["Γεια σου, τι κάνουμε σήμερα;", "ι"], ["Go now", "n"]]) {
      const { target, h2 } = headline(text);
      const before = snapshot(h2);
      const plan = letterPlay.make(env(target))!;
      const lifted = [...h2.querySelectorAll<HTMLElement>("[data-split-char]")].filter((c) => c.style.zIndex === "4");
      expect(lifted.map((c) => c.textContent)).toEqual([letter]);
      plan.cleanup!();
      expect(snapshot(h2)).toEqual(before);
      target.remove();
    }
  });

  it("peek, hide and seek and the word hop touch no inline style, and are skipped without a headline", () => {
    const { target, h2 } = headline("New chat — new ideas.");
    const before = snapshot(h2);
    for (const scene of [peekHeadline, hideAndSeek, hopWords]) {
      expect(scene.make(env(target)), scene.id).not.toBeNull();
      expect(snapshot(h2)).toEqual(before);
      expect(scene.make(env(null)), scene.id).toBeNull();
    }
    expect(letterPlay.make(env(null))).toBeNull();
    target.remove();
  });

  it("hides behind a real word, never a dash, and not the same one twice in a row", () => {
    const { target } = headline("Hi — you.");
    const animated: string[] = [];
    vi.spyOn(HTMLElement.prototype, "animate").mockImplementation(function (this: HTMLElement) {
      animated.push(this.parentElement!.textContent!);
      return { cancel: () => undefined } as Animation;
    });
    for (let i = 0; i < 4; i++) {
      const hold = hideAndSeek.make(env(target))!.holds![0];
      hold.start!();
      hold.stop!();
    }
    const words = animated.filter((w, i) => w !== animated[i - 1]);
    expect(new Set(animated)).toEqual(new Set(["Hi", "you."]));
    expect(words.length).toBe(4);
    target.remove();
  });

  it("peeks out from behind a suggestion only where there is one with room beside it", () => {
    const chips = document.createElement("div");
    const chip = document.createElement("button");
    chips.append(chip);
    const composer = document.createElement("div");
    const at = (left: number, top: number, width: number, height: number) =>
      ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top }) as DOMRect;
    composer.getBoundingClientRect = () => at(100, 300, 600, 56);
    chip.getBoundingClientRect = () => at(200, 372, 180, 38);
    const base = env(null);
    const withChips = (over: Partial<PetEnv["targets"]>) => ({ ...base, targets: { ...base.targets, composer, chips, ...over } });

    const plan = peekChip.make(withChips({}))!;
    expect(chip.style.backgroundColor).not.toBe("");
    plan.cleanup!();
    expect(chip.getAttribute("style") ?? "").toBe("");
    expect(peekChip.make(withChips({ chips: null }))).toBeNull();
    expect(peekChip.make(withChips({ composer: null }))).toBeNull();
    // No room on its left (a phone's full-width chip).
    chip.getBoundingClientRect = () => at(12, 372, 340, 38);
    expect(peekChip.make(withChips({}))).toBeNull();
  });
});

describe("the new chat's bag of scenes", () => {
  it("holds all nineteen scenes and the look-around, each once", () => {
    const ids = GREETING_SCENES.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(20);
    for (const id of ["juggle-sparkles", "idea", "firefly", "paper-plane", "peek-headline", "hide-seek", "hop-words", "letter-play", "peek-chip"]) {
      expect(ids).toContain(id);
    }
  });
});
