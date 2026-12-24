import { describe, expect, it } from "vitest";

import { lookOfPixels } from "@/shared/lib/logoLook";

/**
 * How a vendor's icon sits on its tile, from its own pixels: a finished app
 * icon fills it, a bare mark gets a quiet tile, a black one is flipped on a
 * dark theme, and one that would suffer from either keeps the white plate.
 */
const SIDE = 32;

/** A 32 × 32 icon of one colour: over the whole square, or only a centred mark. */
function icon([red, green, blue]: [number, number, number], shape: "square" | "mark"): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(SIDE * SIDE * 4);
  for (let y = 0; y < SIDE; y += 1) {
    for (let x = 0; x < SIDE; x += 1) {
      const inside = shape === "square" || (x > 7 && x < 24 && y > 7 && y < 24);
      if (inside) pixels.set([red, green, blue, 255], (y * SIDE + x) * 4);
    }
  }
  return pixels;
}

describe("a logo's look", () => {
  it.each([
    ["a coloured square is the tile itself", icon([20, 20, 230], "square"), "fill"],
    ["so is a white one", icon([255, 255, 255], "square"), "fill"],
    ["a bright mark sits on a quiet tile", icon([255, 200, 30], "mark"), "mark"],
    ["a black mark is ink", icon([15, 15, 15], "mark"), "ink"],
    ["a dark coloured mark must not be flipped", icon([20, 0, 110], "mark"), "plate"],
    ["an empty image says nothing", new Uint8ClampedArray(SIDE * SIDE * 4), "plate"],
  ])("%s", (_name, pixels, look) => {
    expect(lookOfPixels(pixels)).toBe(look);
  });

  it("still sees a finished icon whose corners are rounded away", () => {
    const pixels = icon([240, 80, 10], "square");
    for (const [x, y] of [[0, 0], [31, 0], [0, 31], [31, 31]]) pixels[(y * SIDE + x) * 4 + 3] = 0;
    expect(lookOfPixels(pixels)).toBe("fill");
  });

  it("does not cut a drawing that reaches the edge", () => {
    const pixels = icon([255, 255, 255], "square");
    for (let at = 0; at < SIDE; at += 1) pixels.set([0, 0, 0, 255], (at * SIDE + 1) * 4);
    expect(lookOfPixels(pixels)).toBe("mark");
  });
});
