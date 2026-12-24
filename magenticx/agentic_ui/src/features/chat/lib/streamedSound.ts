/**
 * Plays a voice while it is still being made: raw 16-bit mono samples, heard
 * from the first ones that arrive.
 *
 * Written here rather than taken from a library: an `<audio>` element wants a
 * whole file (or a container the Realtime voice does not produce), while Web
 * Audio plays samples as they come. Each batch is scheduled to begin exactly
 * where the one before it ends, so nothing is heard between them. The server
 * makes the sound only a little ahead of the listener, so little is held here.
 */

/** What `/speech/read-aloud` streams (the bridge's `SPEECH_MEDIA_TYPE`). */
const SAMPLE_RATE = 24_000;
const BYTES_PER_SAMPLE = 2;
/** The first batch is short, to be heard at once; later ones longer, for fewer sources. */
const FIRST_BATCH_BYTES = 0.1 * SAMPLE_RATE * BYTES_PER_SAMPLE;
const BATCH_BYTES = 0.4 * SAMPLE_RATE * BYTES_PER_SAMPLE;
/** A head start, so a late second batch does not cut the first word. */
const LEAD_SECONDS = 0.15;

export type StreamedSound = {
  /** Play the stream to its end: resolves once the last of it was heard, or it was stopped. */
  play: (stream: ReadableStream<Uint8Array>) => Promise<void>;
  /** Silence now, for good. */
  stop: () => void;
};

/** iPhones mute Web Audio with the ringer switch unless the page says it plays media. */
function claimPlayback() {
  const session = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (session) session.type = "playback";
}

/** Call it from the click itself: browsers let a page make sound only from a user's gesture. */
export function createStreamedSound(): StreamedSound {
  claimPlayback();
  const context = new AudioContext({ sampleRate: SAMPLE_RATE });
  void context.resume();
  let stopped = false;
  let endsAt = 0;
  let finish: () => void = () => undefined;
  const silenced = new Promise<void>((resolve) => {
    finish = resolve;
  });

  const schedule = (bytes: Uint8Array) => {
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const buffer = context.createBuffer(1, bytes.byteLength / BYTES_PER_SAMPLE, SAMPLE_RATE);
    const samples = buffer.getChannelData(0);
    for (let i = 0; i < samples.length; i += 1) samples[i] = view.getInt16(i * BYTES_PER_SAMPLE, true) / 0x8000;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    if (endsAt < context.currentTime) endsAt = context.currentTime + LEAD_SECONDS;
    source.start(endsAt);
    endsAt += buffer.duration;
    return source;
  };

  const stop = () => {
    if (stopped) return;
    stopped = true;
    void context.close();
    finish();
  };

  const play = async (stream: ReadableStream<Uint8Array>) => {
    const reader = stream.getReader();
    // Leaving the stream tells the server to stop making sound nobody hears.
    void silenced.then(() => reader.cancel().catch(() => undefined));
    let waiting = new Uint8Array(0);
    let last: AudioBufferSourceNode | null = null;
    for (;;) {
      const { done, value } = await reader.read();
      if (stopped) return;
      if (value) {
        const joined = new Uint8Array(waiting.length + value.length);
        joined.set(waiting);
        joined.set(value, waiting.length);
        waiting = joined;
      }
      if (done || waiting.length >= (last ? BATCH_BYTES : FIRST_BATCH_BYTES)) {
        // A network chunk may end in the middle of a sample: its other half is on the way.
        const whole = waiting.length - (waiting.length % BYTES_PER_SAMPLE);
        if (whole) last = schedule(waiting.subarray(0, whole));
        waiting = waiting.slice(whole);
      }
      if (done) break;
    }
    if (last) {
      const heard = new Promise<void>((resolve) => {
        last!.onended = () => resolve();
      });
      await Promise.race([heard, silenced]);
    }
    stop();
  };

  return { play, stop };
}
