/**
 * The quiet noises of the space, made on the spot: no recordings. Off until the page switches it on.
 */
export class Sounds {
  on = false;
  private audio: AudioContext | null = null;
  private out: GainNode | null = null;
  private beat = 0;

  /** Silence for good: the browser gets its audio context back. */
  close() {
    this.on = false;
    void this.audio?.close().catch(() => undefined);
    this.audio = null;
  }

  private ready() {
    if (!this.on) return null;
    if (!this.audio) {
      this.audio = new AudioContext();
      this.out = this.audio.createGain();
      this.out.gain.value = 0.5;
      this.out.connect(this.audio.destination);
    }
    if (this.audio.state === "suspended") void this.audio.resume();
    return this.audio;
  }
  private note(
    freq: number,
    seconds: number,
    loud: number,
    wave: OscillatorType = "sine",
    to = freq,
    wait = 0,
  ) {
    const a = this.ready();
    if (!a) return;
    const o = a.createOscillator(),
      g = a.createGain(),
      f = a.createBiquadFilter(),
      t = a.currentTime + wait;
    o.type = wave;
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(Math.max(30, to), t + seconds);
    f.type = "lowpass";
    f.frequency.value = 2200;
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(loud, t + 0.008);
    g.gain.exponentialRampToValueAtTime(0.0008, t + seconds);
    o.connect(f).connect(g).connect(this.out!);
    o.start(t);
    o.stop(t + seconds + 0.02);
  }
  play(what: "pop" | "kick" | "land" | "boing" | "lift" | "whoosh" | "chime") {
    if (what === "pop") this.note(420, 0.09, 0.16, "sine", 760);
    if (what === "kick") this.note(170, 0.13, 0.3, "sine", 60);
    if (what === "land") this.note(130, 0.16, 0.3, "sine", 55);
    if (what === "boing") this.note(210, 0.28, 0.16, "triangle", 520);
    if (what === "lift") this.note(320, 0.2, 0.12, "triangle", 720);
    if (what === "whoosh") this.note(140, 0.5, 0.1, "sine", 620);
    if (what === "chime")
      [523, 659, 784].forEach((f, i) => this.note(f, 0.3, 0.08, "sine", f, i * 0.08));
  }
  /** The radio's tune, one step at a time; call every frame while it plays. */
  radio(time: number) {
    const step = Math.floor(time * 4);
    if (step === this.beat) return;
    this.beat = step;
    const tune = [0, 7, 12, 7, 4, 7, 11, 7, 5, 9, 12, 9, 7, 11, 14, 11],
      bass = [0, 4, 5, 7];
    this.note(330 * 2 ** (tune[step % 16] / 12), 0.2, 0.06, "triangle");
    if (step % 4 === 0) this.note(82.5 * 2 ** (bass[(step >> 2) % 4] / 12), 0.42, 0.2, "sine");
    if (step % 2) this.note(5200, 0.03, 0.03, "square", 3000);
  }
}
