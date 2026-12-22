/**
 * Which words are being said right now, for the avatar's speech cloud.
 *
 * Neither voice tells where in the text it is, so the time is worked out: a
 * piece starts when its sound does, and lasts as long as it was measured to
 * (the audio file's length, or the realtime voice's own count of audio), or
 * for as long as reading it usually takes until that is known. Within a piece
 * the letters are spread evenly over that time. Close enough for a cloud: a
 * piece is a few seconds, and the next one starts from its own sound.
 */
import { splitLong } from "./voiceTurns";

/** The words on show: one or two lines of the answer, and how many letters of them are said. */
export type Caption = { text: string; shown: number };

/** How fast a voice reads, until a piece's real length is known. */
export const CHARS_PER_SECOND = 14.5;
/** About two lines in the cloud; whole sentences where they fit. */
export const LINE_MAX_CHARS = 95;
/** A measured length further than this from the usual reading time is a mistake, not a slow voice. */
const PLAUSIBLE = 2.5;

type Piece = { lines: string[]; letters: number; text: string; seconds: number; made: boolean };

/** A piece as the cloud shows it, one or two lines at a time. */
export function captionLines(text: string): string[] {
  const lines: string[] = [];
  for (const sentence of text.match(/[\s\S]+?(?:[.!?;…:](?=\s|$)|\n|$)\s*/g) ?? []) {
    const last = lines[lines.length - 1];
    if (last !== undefined && (last + sentence).trimEnd().length <= LINE_MAX_CHARS) {
      lines[lines.length - 1] = last + sentence;
    } else lines.push(...splitLong(sentence, LINE_MAX_CHARS).map((line) => `${line} `));
  }
  return lines.map((line) => line.trim()).filter(Boolean);
}

/** Follows one voice session's answer, piece by piece. Times are in milliseconds, lengths in seconds. */
export function createCaptionTrack() {
  let pieces: Piece[] = [];
  let startedAt: number | null = null;

  const measure = (piece: Piece, seconds: number | null) => {
    const usual = piece.letters / CHARS_PER_SECOND;
    if (seconds !== null && seconds > usual / PLAUSIBLE && seconds < usual * PLAUSIBLE + 1) {
      piece.seconds = seconds;
    }
    piece.made = true;
  };

  return {
    /** A piece will be said after the ones before it. */
    add(text: string) {
      const lines = captionLines(text);
      const letters = lines.reduce((sum, line) => sum + line.length, 0);
      if (letters === 0) return;
      pieces.push({ lines, letters, text, seconds: letters / CHARS_PER_SECOND, made: false });
    },
    /** The realtime voice finished making the next piece's audio, this long (null: it did not say). */
    made(seconds: number | null) {
      const piece = pieces.find((p) => !p.made);
      if (piece) measure(piece, seconds);
    },
    /** Sound came out: the clock runs, unless it already does. */
    sound(now: number) {
      startedAt ??= now;
    },
    /** The sound ran out: what was made has been said. */
    quiet() {
      pieces = pieces.filter((p) => !p.made);
      startedAt = null;
    },
    /** The standard voice plays exactly this piece now; any before it are over. */
    playing(text: string, now: number, seconds: number | null) {
      const at = pieces.findIndex((p) => p.text === text);
      if (at < 0) return;
      pieces = pieces.slice(at);
      measure(pieces[0]!, seconds);
      startedAt = now;
    },
    /** Stopped, or spoken over: nothing more will be said. */
    clear() {
      pieces = [];
      startedAt = null;
    },
    /** The words of this moment, or null in silence. */
    at(now: number): Caption | null {
      if (startedAt === null || pieces.length === 0) return null;
      let elapsed = Math.max(0, now - startedAt) / 1000;
      let piece = pieces[0]!;
      for (const next of pieces) {
        piece = next;
        if (elapsed < next.seconds) break;
        if (next !== pieces[pieces.length - 1]) elapsed -= next.seconds;
      }
      let said = Math.ceil(piece.letters * Math.min(1, elapsed / piece.seconds));
      for (const line of piece.lines) {
        if (said <= line.length) return { text: line, shown: said };
        said -= line.length;
      }
      const last = piece.lines[piece.lines.length - 1]!;
      return { text: last, shown: last.length };
    },
  };
}
