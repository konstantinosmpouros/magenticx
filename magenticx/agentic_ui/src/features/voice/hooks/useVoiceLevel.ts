import { useEffect, useRef, useState, type RefObject } from "react";

import type { VoiceModeStatus } from "@/shared/lib/types";

type Options = {
  status: VoiceModeStatus;
  muted: boolean;
  /** The user's microphone (heard while listening). */
  micStream: MediaStream | null;
  /** The reply's voice (heard while speaking). */
  replyStream: MediaStream | null;
  /** An ancestor of the reactive companion; `--voice-level` goes on its `data-voice-level` parts. */
  targetRef?: RefObject<HTMLElement | null>;
  /** Told the level every frame instead (the avatar's canvas); null when there is none any more. Keep it stable. */
  onLevel?: (level: number | null) => void;
  /** Off under reduced motion: the pet then keeps its own calm loops. */
  enabled: boolean;
};

/** Below this RMS the stream counts as silence (room noise, line hiss). */
const FLOOR = 0.012;
/** The RMS that reads as full voice; speech sits around 0.05-0.25. */
const FULL = 0.2;
/**
 * Where the level is written: the companion's own consumers of it (its mouth,
 * body, halo and arcs), not the ancestor. `--voice-level` is registered with
 * `inherits: false` (companion.css), so a write restyles those few elements
 * only. Written on the ancestor as an inherited property, each frame's write
 * restyled every element of the pet below it: measured in the perf lab
 * (voice mode, speaking, 4x CPU) ~200 ms of style recalc per second and 41 of
 * 298 frames over 25 ms.
 */
const LEVEL_TARGETS = "[data-voice-level]";

/** Per-frame easing: the level rises fast with a syllable and falls slower. */
const ATTACK = 0.55;
const RELEASE = 0.14;

type AudioContextCtor = typeof AudioContext;

/**
 * The live sound level of the voice conversation, for the voice body's pet:
 * while the assistant speaks, its reply's voice; while listening, the user's
 * microphone; otherwise silence. Each stream feeds a WebAudio analyser on this
 * device only (nothing is recorded or sent anywhere, and nothing is routed to
 * the speakers, so there is no echo). Every animation frame the level (0..1,
 * eased) is written to `--voice-level` on the target's `data-voice-level`
 * elements, so the pet reacts without a React render per frame.
 *
 * Returns whether a level is live: false with no WebAudio, under reduced
 * motion or before a stream exists, and the pet then keeps its own loops.
 */
export function useVoiceLevel({ status, muted, micStream, replyStream, targetRef, onLevel, enabled }: Options): boolean {
  const [live, setLive] = useState(false);
  // Read by the frame loop, so a status change never restarts the audio graph.
  const statusRef = useRef(status);
  statusRef.current = status;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;

  useEffect(() => {
    const Ctor: AudioContextCtor | undefined =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: AudioContextCtor }).webkitAudioContext;
    const target = targetRef?.current ?? null;
    const streams = [micStream, replyStream].filter(
      (stream): stream is MediaStream => Boolean(stream && stream.getAudioTracks().length > 0),
    );
    if (!enabled || !Ctor || (!target && !onLevel) || streams.length === 0) {
      setLive(false);
      return;
    }

    let context: AudioContext;
    try {
      context = new Ctor();
    } catch {
      setLive(false);
      return;
    }
    // A context made without a fresh gesture can start suspended; the click
    // that opened voice mode allows it to resume.
    context.resume().catch(() => undefined);

    const listen = (stream: MediaStream | null) => {
      if (!stream || stream.getAudioTracks().length === 0) return null;
      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.2;
      source.connect(analyser);
      return { source, analyser, samples: new Uint8Array(analyser.fftSize) };
    };
    let mic: ReturnType<typeof listen> = null;
    let reply: ReturnType<typeof listen> = null;
    try {
      mic = listen(micStream);
      reply = listen(replyStream);
    } catch {
      context.close().catch(() => undefined);
      setLive(false);
      return;
    }

    const rms = (tap: NonNullable<ReturnType<typeof listen>>) => {
      tap.analyser.getByteTimeDomainData(tap.samples);
      let sum = 0;
      for (const sample of tap.samples) {
        const v = (sample - 128) / 128;
        sum += v * v;
      }
      return Math.sqrt(sum / tap.samples.length);
    };

    let level = 0;
    let written = -1;
    let frame = 0;
    const tick = () => {
      const current = statusRef.current;
      const tap = current === "speaking" ? reply : current === "listening" && !mutedRef.current ? mic : null;
      const raw = tap ? Math.min(1, Math.max(0, (rms(tap) - FLOOR) / (FULL - FLOOR))) : 0;
      // A gentle curve: quiet speech still moves the mouth visibly.
      const goal = Math.pow(raw, 0.7);
      level += (goal - level) * (goal > level ? ATTACK : RELEASE);
      onLevel?.(level);
      if (target && Math.abs(level - written) > 0.004) {
        written = level;
        const value = level.toFixed(3);
        // Looked up per write: the companion may re-render its parts.
        target.querySelectorAll<HTMLElement | SVGElement>(LEVEL_TARGETS).forEach((el) => {
          el.style.setProperty("--voice-level", value);
        });
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    setLive(true);

    return () => {
      cancelAnimationFrame(frame);
      mic?.source.disconnect();
      reply?.source.disconnect();
      context.close().catch(() => undefined);
      onLevel?.(null);
      target?.querySelectorAll<HTMLElement | SVGElement>(LEVEL_TARGETS).forEach((el) => {
        el.style.removeProperty("--voice-level");
      });
    };
  }, [enabled, micStream, onLevel, replyStream, targetRef]);

  return live;
}
