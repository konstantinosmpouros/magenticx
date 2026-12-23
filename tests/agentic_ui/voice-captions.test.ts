import { describe, expect, it } from "vitest";

import {
  captionLines,
  CHARS_PER_SECOND,
  createCaptionTrack,
  LINE_MAX_CHARS,
} from "@/features/voice/lib/captions";

/** The words in the avatar's cloud (captions.ts): which line, and how much of it is said by now. */

describe("captionLines", () => {
  it("keeps short sentences together and long ones apart", () => {
    expect(captionLines("Of course! It is big.")).toEqual(["Of course! It is big."]);
    const long =
      "This sentence is long enough to fill most of the cloud on its own, really. And a second one.";
    for (const line of captionLines(`${long} ${long}`)) {
      expect(line.length).toBeLessThanOrEqual(LINE_MAX_CHARS);
    }
  });

  it("cuts a sentence that has no end, and loses no word", () => {
    const text = "word ".repeat(60).trim();
    const lines = captionLines(text);
    expect(lines.every((line) => line.length <= LINE_MAX_CHARS)).toBe(true);
    expect(lines.join(" ")).toBe(text);
  });

  it("has nothing to show for nothing", () => {
    expect(captionLines("  \n ")).toEqual([]);
  });
});

describe("createCaptionTrack", () => {
  const TEXT = "The sea is big and blue.";
  const usual = (TEXT.length / CHARS_PER_SECOND) * 1000;

  it("is silent until sound comes out, then reveals the words at reading speed", () => {
    const track = createCaptionTrack();
    track.add(TEXT);
    expect(track.at(5_000)).toBeNull();
    track.sound(1_000);
    expect(track.at(1_000)).toEqual({ text: TEXT, shown: 0 });
    const half = track.at(1_000 + usual / 2)!;
    expect(half.shown).toBeGreaterThan(TEXT.length * 0.4);
    expect(half.shown).toBeLessThan(TEXT.length * 0.6);
    expect(track.at(1_000 + usual * 3)).toEqual({ text: TEXT, shown: TEXT.length });
  });

  it("follows a measured length, and ignores one that cannot be right", () => {
    const track = createCaptionTrack();
    track.add(TEXT);
    track.sound(0);
    track.made((usual / 1000) * 2);
    expect(track.at(usual)!.shown).toBeLessThan(TEXT.length * 0.6);

    const odd = createCaptionTrack();
    odd.add(TEXT);
    odd.sound(0);
    odd.made(900);
    expect(odd.at(usual)!.shown).toBe(TEXT.length);
  });

  it("goes on to the next piece without a new sound (the realtime voice)", () => {
    const track = createCaptionTrack();
    track.add(TEXT);
    track.add("Whales live there.");
    track.sound(0);
    track.sound(usual); // more sound does not start the clock again
    expect(track.at(usual + 300)!.text).toBe("Whales live there.");
  });

  it("starts each piece from its own file (the standard voice), past one that failed", () => {
    const track = createCaptionTrack();
    track.add("This one never played.");
    track.add(TEXT);
    track.playing(TEXT, 9_000, null);
    expect(track.at(9_000)).toEqual({ text: TEXT, shown: 0 });
  });

  it("drops what was said when the sound runs out, and everything when stopped", () => {
    const track = createCaptionTrack();
    track.add(TEXT);
    track.sound(0);
    track.made(null);
    track.add("Next.");
    track.quiet();
    expect(track.at(100)).toBeNull();
    track.sound(200);
    expect(track.at(200)!.text).toBe("Next.");
    track.clear();
    track.sound(300);
    expect(track.at(300)).toBeNull();
  });
});
