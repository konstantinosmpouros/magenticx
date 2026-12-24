/**
 * The pure pieces of voice mode running the real agent (no React, no audio
 * nodes), so each can be tested on its own:
 *
 * - `createTurnDetector` — where a spoken turn starts and ends, from the
 *   microphone's loudness: an adaptive noise floor, a few loud frames to start,
 *   a pause to end. While an answer is playing the bar is higher, so the
 *   speakers' own sound (what echo cancellation leaves) does not barge in.
 * - `encodeWav` — a turn's samples as a 16 kHz mono WAV for speech-to-text.
 * - `answerText` / `nextSpokenPieces` — the streaming answer, cut into pieces
 *   to speak: the first sentence as soon as it is complete (so the first words
 *   come quickly), then a few sentences at a time, the rest when the run ends.
 *
 * Written here rather than taken from a library: a voice-activity detector or
 * a WAV encoder package would be a new dependency for some forty lines each,
 * and the chunking follows this app's run timeline.
 */
import type { InferenceRun } from "@/shared/lib/types";

// ---------------------------------------------------------------------------
// Turn detection
// ---------------------------------------------------------------------------

type TurnEvent = "start" | "end" | "discard";

type TurnDetectorOptions = {
  /** Loudness above the noise floor that counts as speech, as a multiple of the floor. */
  ratio?: number;
  /** The quietest loudness that can ever count as speech (RMS). */
  minLevel?: number;
  /** How long it must stay loud before a turn starts. */
  startMs?: number;
  /** How long a pause ends the turn. */
  endSilenceMs?: number;
  /** A turn shorter than this was a cough or a click: discarded. */
  minSpeechMs?: number;
  /** A turn this long is ended anyway. */
  maxTurnMs?: number;
  /** While an answer plays, the bar is this many times higher (echo). */
  playbackFactor?: number;
};

const DEFAULTS: Required<TurnDetectorOptions> = {
  ratio: 3,
  minLevel: 0.012,
  startMs: 150,
  endSilenceMs: 700,
  minSpeechMs: 350,
  maxTurnMs: 60_000,
  playbackFactor: 2.5,
};

/**
 * A loudness-driven turn detector. Feed it one RMS value per audio frame with
 * the frame's time; it answers with the events that frame caused.
 */
export function createTurnDetector(options: TurnDetectorOptions = {}) {
  const o = { ...DEFAULTS, ...options };
  let floor = o.minLevel / o.ratio;
  let loudSince: number | null = null;
  let speaking = false;
  let turnStart = 0;
  let lastLoud = 0;

  return {
    get speaking() {
      return speaking;
    },
    /** One frame: its loudness, its time, and whether an answer is playing. */
    push(rms: number, nowMs: number, playing = false): TurnEvent[] {
      const bar = Math.max(o.minLevel, floor * o.ratio) * (playing ? o.playbackFactor : 1);
      const loud = rms >= bar;
      // The floor follows the room only while nobody speaks: slowly, so a
      // speaker's voice never raises it.
      if (!speaking && !loud) floor = floor * 0.95 + rms * 0.05;

      if (!speaking) {
        if (!loud) {
          loudSince = null;
          return [];
        }
        loudSince ??= nowMs;
        if (nowMs - loudSince < o.startMs) return [];
        speaking = true;
        turnStart = loudSince;
        lastLoud = nowMs;
        return ["start"];
      }

      if (loud) lastLoud = nowMs;
      const long = nowMs - turnStart >= o.maxTurnMs;
      if (nowMs - lastLoud < o.endSilenceMs && !long) return [];
      speaking = false;
      loudSince = null;
      return lastLoud - turnStart >= o.minSpeechMs ? ["end"] : ["discard"];
    },
    /** Forget the current turn (muted, or the session was interrupted). */
    reset() {
      speaking = false;
      loudSince = null;
    },
  };
}

/** The loudness (RMS) of one frame of samples. */
export function rms(samples: Float32Array): number {
  let sum = 0;
  for (let i = 0; i < samples.length; i += 1) sum += samples[i]! * samples[i]!;
  return samples.length ? Math.sqrt(sum / samples.length) : 0;
}

// ---------------------------------------------------------------------------
// WAV
// ---------------------------------------------------------------------------

/** The speech-to-text rate: plenty for a voice, a third of the bytes of 48 kHz. */
const WAV_RATE = 16_000;

/**
 * Frames recorded at `inputRate` as one 16-bit mono WAV at 16 kHz, averaging
 * the samples each output sample covers (a simple low-pass before decimating).
 */
export function encodeWav(frames: Float32Array[], inputRate: number, outputRate = WAV_RATE): Blob {
  const total = frames.reduce((n, frame) => n + frame.length, 0);
  const input = new Float32Array(total);
  let offset = 0;
  for (const frame of frames) {
    input.set(frame, offset);
    offset += frame.length;
  }
  const step = inputRate / outputRate;
  const length = Math.floor(total / step);
  const buffer = new ArrayBuffer(44 + length * 2);
  const view = new DataView(buffer);
  const text = (at: number, value: string) => {
    for (let i = 0; i < value.length; i += 1) view.setUint8(at + i, value.charCodeAt(i));
  };
  text(0, "RIFF");
  view.setUint32(4, 36 + length * 2, true);
  text(8, "WAVE");
  text(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, 1, true); // mono
  view.setUint32(24, outputRate, true);
  view.setUint32(28, outputRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  text(36, "data");
  view.setUint32(40, length * 2, true);
  for (let i = 0; i < length; i += 1) {
    const from = Math.floor(i * step);
    const to = Math.min(total, Math.floor((i + 1) * step));
    let sum = 0;
    for (let j = from; j < to; j += 1) sum += input[j]!;
    const sample = Math.max(-1, Math.min(1, to > from ? sum / (to - from) : 0));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return new Blob([buffer], { type: "audio/wav" });
}

// ---------------------------------------------------------------------------
// The answer, piece by piece
// ---------------------------------------------------------------------------

/**
 * What the run has said so far, as a voice would say it: the main agent's own
 * text, block after block (sub-agents' and tools' output are not read out).
 * The notes it writes between its steps are included — in a conversation,
 * "let me look that up" is what a person would say too. What only makes sense to
 * the eye (code, diagrams, tables) is left out here, on the whole text, since a
 * block may span several spoken pieces.
 */
export function answerText(run: Pick<InferenceRun, "timeline" | "content"> | null | undefined): string {
  const blocks = run?.timeline?.blocks;
  if (!blocks) return withoutBlocks(run?.content ?? "");
  return blocks
    .filter((block): block is Extract<typeof block, { kind: "content" }> => block.kind === "content")
    .map((block) => withoutBlocks(block.text))
    .filter(Boolean)
    .join("\n\n");
}

/** A piece's size: the first one as soon as a sentence ends, later ones fuller. */
const FIRST_PIECE_MIN = 1;
/** The first piece may end at a comma once it is this long (a clause, not "Yes,"). */
const FIRST_CLAUSE_MIN = 24;
const PIECE_MIN_CHARS = 180;
/** Under the bridge's VOICE_SPEAK_MAX_CHARS (600). */
const PIECE_MAX_CHARS = 500;

// A sentence ends at punctuation FOLLOWED by a space (a streamed "3." may yet
// become "3.14"), or at a line break.
const SENTENCE_END = /[.!?;…:](?=\s)|\n/g;
// The first piece may also end at a comma (followed by a space, as above).
const FIRST_PHRASE_END = /[.!?;…:,](?=\s)|\n/g;

/** Split text at word boundaries into pieces of at most `max` characters. */
export function splitLong(text: string, max: number): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const cut = rest.lastIndexOf(" ", max);
    const at = cut > max / 2 ? cut : max;
    pieces.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest) pieces.push(rest);
  return pieces;
}

/**
 * The pieces of `text` ready to speak, from `spokenUpTo` on.
 *
 * Only whole sentences are taken while the run streams; `final` (the run has
 * ended) takes the rest too. The first piece of an answer goes as soon as one
 * sentence — or a clause of `FIRST_CLAUSE_MIN`+ characters up to a comma — is
 * complete; later ones wait for about `PIECE_MIN_CHARS`, so the
 * voice speaks in fewer, smoother calls.
 */
export function nextSpokenPieces(
  text: string,
  spokenUpTo: number,
  { final, first }: { final: boolean; first: boolean },
): { pieces: string[]; spokenUpTo: number } {
  const pending = text.slice(spokenUpTo);
  let cut = 0;
  if (final) {
    cut = pending.length;
  } else {
    const minimum = first ? FIRST_PIECE_MIN : PIECE_MIN_CHARS;
    for (const match of pending.matchAll(first ? FIRST_PHRASE_END : SENTENCE_END)) {
      const end = (match.index ?? 0) + match[0].length;
      if (match[0] === "," && end < FIRST_CLAUSE_MIN) continue;
      if (end >= minimum) {
        cut = end;
        if (!first && end >= PIECE_MAX_CHARS) break;
        if (first) break;
      }
    }
  }
  if (cut === 0) return { pieces: [], spokenUpTo };
  const chunk = pending.slice(0, cut).trim();
  return {
    pieces: chunk ? splitLong(chunk, PIECE_MAX_CHARS) : [],
    spokenUpTo: spokenUpTo + cut,
  };
}

// ---------------------------------------------------------------------------
// Speakable text (the realtime voice reads straight from the browser)
// ---------------------------------------------------------------------------

const FENCE = /^[\s>]*(`{3,}|~{3,})(.*)$/;
const TABLE_ROW = /^[\s>]*\|/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const MATH = /\$\$([\s\S]*?)\$\$|\$\$[\s\S]*$|\\\[[\s\S]*?\\\]|\\\([\s\S]*?\\\)/g;
/** A formula this short with nothing but plain symbols can be said ("E = mc^2"). */
const SAYABLE_MATH = /^[^\\{}\n]{1,40}$/;

const IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const LINK = /\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g;
const AUTOLINK = /<https?:\/\/[^>\s]+>/g;
const URL_TEXT = /\b(?:https?:\/\/|www\.)[^\s<>()[\]]+/gi;
const CITATION = /\[(?:src:|\^)[^\]]*\]/g;
const HTML = /<!--[\s\S]*?-->|<\/?[a-z][^<>]*>/gi;
const BULLET = /^([ \t]*)(?:[-*+•][ \t]+)?(?:\[[ xX]\][ \t]+)?/gm;
const MARKS = /(\*\*|__|~~|`+|^#{1,6}\s+|^\s*>\s?)/gm;
const STARS = /(^|[^\p{L}\p{N}_*])\*([^\s*][^*\n]*)\*(?![\p{L}\p{N}_*])/gmu;
const UNDERSCORES = /(^|[^\p{L}\p{N}_])_([^\s_][^_\n]*)_(?![\p{L}\p{N}_])/gmu;
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]|\uFE0F|\u200D|\u20E3/gu;

/**
 * `text` without what nobody can listen to: fenced blocks (code, diagrams,
 * charts), tables, display formulas and rules. Safe on a streaming answer: an
 * unfinished block is left out to its end, so what was already returned never
 * changes as more arrives.
 */
export function withoutBlocks(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of (text || "").split("\n")) {
    const mark = FENCE.exec(line);
    if (fence !== null) {
      if (mark && mark[1]!.startsWith(fence) && !mark[2]!.trim()) fence = null;
      continue;
    }
    // "```npm i``` installs it" is inline code on one line, not a block.
    if (mark && !(mark[1]!.startsWith("`") && mark[2]!.includes("`"))) fence = mark[1]!;
    else if (!TABLE_ROW.test(line) && !RULE.test(line)) kept.push(line);
  }
  return kept.join("\n").replace(MATH, (_m, formula?: string) => {
    const plain = (formula ?? "").trim();
    return SAYABLE_MATH.test(plain) ? plain : "";
  });
}

/**
 * `text` as it should be said: the bridge's `spoken_answer.speakable`, in the
 * browser (change them together). The realtime voice reads straight from here
 * (the standard fallback gets it from the bridge's speak route), so it must
 * never be handed an address, a citation marker or Markdown punctuation either.
 */
export function speakableText(text: string): string {
  return withoutBlocks(text)
    .replace(IMAGE, (_m, alt: string) => alt.trim())
    .replace(LINK, (_m, label: string) => label)
    .replace(AUTOLINK, "")
    .replace(URL_TEXT, "")
    .replace(CITATION, "")
    .replace(HTML, "")
    .replace(BULLET, "$1")
    .replace(MARKS, "")
    .replace(STARS, "$1$2")
    .replace(UNDERSCORES, "$1$2")
    .replace(EMOJI, "")
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,;:!?])/g, "$1")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

// ---------------------------------------------------------------------------
// What voice mode says on its own
// ---------------------------------------------------------------------------

/** Greek when the user's last turn was in Greek letters, English otherwise. */
export const spokenLanguageOf = (text: string): "el" | "en" =>
  /[Ͱ-Ͽἀ-῿]/.test(text) ? "el" : "en";

export const VOICE_PHRASES = {
  approval: {
    el: "Χρειάζομαι την έγκρισή σου για να συνεχίσω. Δες την κάρτα στη συζήτηση.",
    en: "I need your approval to continue. Check the card in the chat.",
  },
  rest: {
    el: "Η υπόλοιπη απάντηση είναι στη συζήτηση.",
    en: "The rest of the answer is in the chat.",
  },
} as const;
