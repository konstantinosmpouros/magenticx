import { describe, expect, it } from "vitest";

import {
  answerText,
  createTurnDetector,
  encodeWav,
  nextSpokenPieces,
  rms,
  speakableText,
  spokenLanguageOf,
  withoutBlocks,
} from "@/features/voice/lib/voiceTurns";
import type { InferenceRun } from "@/shared/lib/types";

/**
 * The pure pieces of voice mode running the real agent: where a spoken turn
 * starts and ends, the WAV sent to speech-to-text, and the streaming answer cut
 * into pieces to speak.
 */

/** Feed `ms` of frames at loudness `level`, 50 ms each, from `t`. */
function feed(detector: ReturnType<typeof createTurnDetector>, t: number, ms: number, level: number, playing = false) {
  const events: string[] = [];
  for (let at = t; at < t + ms; at += 50) events.push(...detector.push(level, at, playing));
  return { events, t: t + ms };
}

describe("a spoken turn", () => {
  it("starts after a moment of speech and ends after a pause", () => {
    const detector = createTurnDetector();
    let step = feed(detector, 0, 500, 0.001); // room noise
    expect(step.events).toEqual([]);
    step = feed(detector, step.t, 600, 0.2); // speech
    expect(step.events).toEqual(["start"]);
    step = feed(detector, step.t, 400, 0.001); // a short pause: still the same turn
    expect(step.events).toEqual([]);
    step = feed(detector, step.t, 800, 0.001); // the pause is long enough now
    expect(step.events).toEqual(["end"]);
  });

  it("discards a click too short to be speech", () => {
    const detector = createTurnDetector();
    let step = feed(detector, 0, 500, 0.001);
    step = feed(detector, step.t, 200, 0.2);
    expect(step.events).toEqual(["start"]);
    step = feed(detector, step.t, 1200, 0.001);
    expect(step.events).toEqual(["discard"]);
  });

  it("asks for more while an answer plays, so the speakers do not barge in", () => {
    const detector = createTurnDetector();
    feed(detector, 0, 500, 0.001);
    // Loud enough for a turn at rest, not over the answer.
    expect(feed(detector, 500, 600, 0.02, true).events).toEqual([]);
    expect(feed(detector, 1100, 600, 0.2, true).events).toEqual(["start"]);
  });

  it("measures loudness", () => {
    expect(rms(new Float32Array([0.5, -0.5, 0.5, -0.5]))).toBeCloseTo(0.5);
    expect(rms(new Float32Array())).toBe(0);
  });
});

describe("the WAV", () => {
  it("is 16 kHz mono 16-bit, downsampled from the microphone's rate", async () => {
    const frames = [new Float32Array(48_000).fill(0.25)]; // one second at 48 kHz
    const wav = encodeWav(frames, 48_000);
    const view = new DataView(await wav.arrayBuffer());
    expect(wav.type).toBe("audio/wav");
    expect(view.getUint32(24, true)).toBe(16_000);
    expect(view.getUint16(22, true)).toBe(1);
    expect(view.getUint32(40, true)).toBe(16_000 * 2);
    expect(view.getInt16(44, true)).toBe(8191); // 0.25 of full scale
  });
});

const runWith = (blocks: Array<{ kind: string; text?: string }>): Pick<InferenceRun, "timeline" | "content"> =>
  ({ timeline: { blocks } as unknown as InferenceRun["timeline"], content: null }) as Pick<InferenceRun, "timeline" | "content">;

describe("the answer, piece by piece", () => {
  it("reads the agent's own text, not its tools'", () => {
    const run = runWith([
      { kind: "content", text: "Let me check." },
      { kind: "tool", text: "ignored" },
      { kind: "content", text: "It is sunny." },
    ]);
    expect(answerText(run)).toBe("Let me check.\n\nIt is sunny.");
  });

  it("speaks the first sentence at once, then waits for fuller pieces", () => {
    const text = "Γεια σου! Σήμερα ο καιρός είναι ";
    const first = nextSpokenPieces(text, 0, { final: false, first: true });
    expect(first.pieces).toEqual(["Γεια σου!"]);
    // A short sentence next is held until there is more to say.
    const more = "Γεια σου! Σήμερα ο καιρός είναι καλός. ";
    expect(nextSpokenPieces(more, first.spokenUpTo, { final: false, first: false }).pieces).toEqual([]);
    // The run ended: the rest goes.
    expect(nextSpokenPieces(more, first.spokenUpTo, { final: true, first: false }).pieces).toEqual([
      "Σήμερα ο καιρός είναι καλός.",
    ]);
  });

  it("lets the first piece end at a comma once it is a real clause", () => {
    // "Yes," alone is too short to be worth a call of its own.
    expect(nextSpokenPieces("Ναι, θα ", 0, { final: false, first: true }).pieces).toEqual([]);
    expect(
      nextSpokenPieces("Ναι, θα σου πω για τον καιρό σήμερα, γιατί ", 0, { final: false, first: true }).pieces,
    ).toEqual(["Ναι, θα σου πω για τον καιρό σήμερα,"]);
    // Later pieces still wait for whole sentences.
    expect(nextSpokenPieces("Και αύριο, ", 0, { final: false, first: false }).pieces).toEqual([]);
  });

  it("never cuts a number that is still streaming", () => {
    expect(nextSpokenPieces("Pi is 3.", 0, { final: false, first: true }).pieces).toEqual([]);
    expect(nextSpokenPieces("Pi is 3.14. Nice", 0, { final: false, first: true }).pieces).toEqual(["Pi is 3.14."]);
  });

  it("keeps every piece under the bridge's limit", () => {
    const long = `${"word ".repeat(400)}end.`;
    const { pieces } = nextSpokenPieces(long, 0, { final: true, first: false });
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.every((piece) => piece.length <= 500)).toBe(true);
  });

  it("answers in Greek after a Greek turn", () => {
    expect(spokenLanguageOf("Τι ώρα είναι;")).toBe("el");
    expect(spokenLanguageOf("What time is it?")).toBe("en");
  });
});

describe("the realtime voice's text", () => {
  it("never reads an address, a citation or Markdown marks", () => {
    expect(
      speakableText("See **the docs** at https://example.com and [the guide](https://x.io/a) [src:ab12cd]."),
    ).toBe("See the docs at and the guide.");
    expect(speakableText("# Title\n> quoted `code`")).toBe("Title\nquoted code");
  });

  it("passes over what is made for the eye, like the bridge", () => {
    const answer =
      "## The plan 🚀\n\n- **First** the *setup* of my_file_name\n- [x] Done[^1]\n\n" +
      "```mermaid\ngraph TD; A-->B\n```\n\nThen this:\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n\n" +
      "  ~~~python\nprint('```')\n  ~~~\nWhere $$E=mc^2$$ costs $5.<br>\n$$\n\\frac{a}{b}\n$$\nThe end.";
    expect(speakableText(answer)).toBe(
      "The plan\n\nFirst the setup of my_file_name\nDone\n\nThen this:\n\nWhere E=mc^2 costs $5.\n\nThe end.",
    );
    expect(speakableText("Το *σχέδιο* και το _τέλος_")).toBe("Το σχέδιο και το τέλος");
    expect(speakableText("```npm i``` installs it")).toBe("npm i installs it");
  });

  it("never takes back what a streaming answer already said", () => {
    const answer = "Look. \n```js\nlet a. b\n```\nNext. \n| a. | b |\n|---|---|\nMath $$a. b$$ ends. \nDone.";
    let spoken = 0;
    let said = "";
    for (let end = 1; end <= answer.length; end += 1) {
      const text = withoutBlocks(answer.slice(0, end));
      // A block dropped at the very end takes its line break with it, until more text follows.
      expect(text.startsWith(said.trimEnd())).toBe(true);
      spoken = nextSpokenPieces(text, spoken, { final: false, first: true }).spokenUpTo;
      said = text.slice(0, spoken);
    }
    expect(said).toBe("Look. \nNext. \nMath a. b ends. \n");
  });
});
