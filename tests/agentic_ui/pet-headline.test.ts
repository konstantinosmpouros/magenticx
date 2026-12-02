// @vitest-environment happy-dom
import { describe, expect, it } from "vitest";

import { COMPANION_PET_GEOMETRY } from "@/shared/lib/consts";
import { juggleStop, tipLetter } from "@/shared/lib/pet-motion/scenes-letters";
import type { PetEnv } from "@/shared/lib/types";

/**
 * The letter games (shared/lib/pet-motion/scenes-letters.ts) play with the
 * greeting's headline, which SplitText renders as `[data-split-char]` spans
 * under an aria-label. They may only borrow inline styles (a transform
 * origin, a stacking order, the headline's overflow) and must give them all
 * back: the headline ends exactly as it started, its text and label intact.
 * Without the target (no headline, no final full stop) a scene is skipped.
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

  it("skips the full stop game when the greeting doesn't end with one", () => {
    const { target } = headline("What do you want to accomplish today?");
    expect(juggleStop.make(env(target))).toBeNull();
    target.remove();
  });

  it("skips both games without a headline", () => {
    expect(tipLetter.make(env(null))).toBeNull();
    expect(juggleStop.make(env(null))).toBeNull();
  });
});
