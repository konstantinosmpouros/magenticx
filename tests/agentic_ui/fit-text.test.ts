/**
 * How a work card shortens a text: at a whole word, or to the name before a colon.
 */
import { describe, expect, it } from "vitest";

import { beforeColon, wholeWords } from "@/features/chat/lib/fitText";

const upTo = (length: number) => (text: string) => text.length <= length;

describe("a text with too little room", () => {
  it("ends after a whole word, without what joined the next one", () => {
    const text = "Heat pump vs gas boiler, cost and subsidies";
    for (let room = 5; room < text.length; room += 1) {
      const cut = wholeWords(text, upTo(room));
      expect(cut.length).toBeLessThanOrEqual(Math.max(room, "Heat…".length));
      expect(text.startsWith(cut.slice(0, -1))).toBe(true);
      expect(cut).toMatch(/[a-z]…$/);
      expect(text[cut.length - 1]).toMatch(/[\s,]/);
    }
    expect(wholeWords("Τι κοστίζει μια αντλία θερμότητας (με ζεστό νερό)", upTo(37))).toBe("Τι κοστίζει μια αντλία θερμότητας…");
  });

  it("keeps the first word even when nothing fits", () => {
    expect(wholeWords("Datenschutzgrundverordnung heute", upTo(3))).toBe("Datenschutzgrundverordnung…");
  });

  it("is its name before a colon, when that says enough", () => {
    expect(beforeColon("Heat pump vs gas boiler for a flat: purchase cost and subsidies")).toBe("Heat pump vs gas boiler for a flat");
    expect(beforeColon("Naxos: what to see in a week")).toBeNull();
    expect(beforeColon("The ferry that leaves at 9:00 every day")).toBeNull();
    expect(beforeColon("No colon at all in this one")).toBeNull();
  });
});
