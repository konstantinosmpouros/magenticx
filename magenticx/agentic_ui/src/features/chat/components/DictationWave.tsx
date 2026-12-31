import { useEffect, useRef } from "react";
import { useReducedMotion } from "framer-motion";

import { cn } from "@/shared/lib/utils";

/** A bar's width, a dot's size, the step from one to the next, and how long a step takes. */
const BAR_PX = 3;
const DOT_PX = 2;
const STEP_PX = 5.5;
const STEP_MS = 90;
/** The tallest bar; the box is taller, so no sound reaches its edges. */
const TALLEST_PX = 24;
/** Over this much of the left edge the oldest bars fade away, once they slide. */
const FADE_PX = 24;
/** Below this loudness (RMS) it is silence; at the second, a full bar. Speech sits around 0.05-0.25. */
const SILENCE = 0.012;
const FULL = 0.2;
/** How much of the way to its height a bar goes in a frame, as it comes in. */
const GROWTH = 0.25;

const loudness = (samples: Uint8Array) => {
  let sum = 0;
  for (const sample of samples) sum += ((sample - 128) / 128) ** 2;
  const rms = Math.sqrt(sum / samples.length);
  return Math.min(1, Math.max(0, (rms - SILENCE) / (FULL - SILENCE))) ** 0.7;
};

/**
 * What the microphone hears while dictating, as Claude's app shows it: a line
 * of dots that fills with bars from the left; once full, the bars slide left.
 *
 * Drawn on a canvas straight from the stream, with no React render per frame.
 * Written here because the library it replaces re-rendered the whole composer
 * for every frame and drew past its box. Without a stream the last bars stay,
 * dimmed: the take is being transcribed.
 */
export function DictationWave({ stream, className }: { stream: MediaStream | null; className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const reduceMotion = useReducedMotion();
  /** Something was drawn: without a stream it stays as it is. */
  const drawnRef = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    const brush = canvas?.getContext("2d");
    if (!canvas || !brush) return;

    let size = { width: 0, height: 0 };
    /** How many bars the box holds. */
    let places = 0;
    let color = "";
    /** Oldest first: the height each bar has reached (0..1), and the one it goes to. */
    let bars: { shown: number; level: number }[] = [];

    /** `progress`: how far the current step is (0..1), which is how far a full row has slid. */
    const draw = (progress: number) => {
      brush.clearRect(0, 0, size.width, size.height);
      brush.fillStyle = color;
      const slides = bars.length > places;
      for (let place = 0; place < Math.max(places, bars.length); place += 1) {
        const bar = bars[place];
        const width = bar ? BAR_PX : DOT_PX;
        const height = bar ? Math.max(BAR_PX, bar.shown * TALLEST_PX) : DOT_PX;
        const x = (slides ? place - progress : place) * STEP_PX + (BAR_PX - width) / 2;
        const edge = slides ? Math.min(1, Math.max(0, x / FADE_PX)) : 1;
        brush.globalAlpha = (bar ? 0.9 : 0.4) * edge;
        brush.beginPath();
        brush.roundRect(x, (size.height - height) / 2, width, height, width / 2);
        brush.fill();
      }
    };
    const fit = () => {
      const { clientWidth: width, clientHeight: height } = canvas;
      const scale = window.devicePixelRatio || 1;
      size = { width, height };
      places = Math.max(1, Math.floor((width - BAR_PX) / STEP_PX) + 1);
      bars = bars.slice(-places);
      canvas.width = Math.round(width * scale);
      canvas.height = Math.round(height * scale);
      brush.setTransform(scale, 0, 0, scale, 0, 0);
      color = getComputedStyle(canvas).color;
      draw(0);
    };

    // The dots, until there is something to hear.
    if (stream || !drawnRef.current) fit();
    drawnRef.current = true;
    if (!stream) return;
    const observer = new ResizeObserver(fit);
    observer.observe(canvas);

    const audio = new AudioContext();
    void audio.resume().catch(() => undefined);
    const analyser = audio.createAnalyser();
    analyser.fftSize = 512;
    audio.createMediaStreamSource(stream).connect(analyser);
    const samples = new Uint8Array(analyser.fftSize);

    let frame = 0;
    let stepStart = performance.now();
    let loudest = 0;
    const tick = (now: number) => {
      analyser.getByteTimeDomainData(samples);
      loudest = Math.max(loudest, loudness(samples));
      if (now - stepStart >= STEP_MS) {
        if (bars.length > places) bars.shift();
        bars.push({ shown: 0, level: loudest });
        loudest = 0;
        // After a pause (another tab was in front) go on from now.
        stepStart = now - stepStart > 4 * STEP_MS ? now : stepStart + STEP_MS;
      }
      for (const bar of bars) bar.shown += (bar.level - bar.shown) * GROWTH;
      draw(reduceMotion ? 1 : Math.min(1, Math.max(0, (now - stepStart) / STEP_MS)));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      void audio.close().catch(() => undefined);
    };
  }, [reduceMotion, stream]);

  return (
    <canvas
      ref={canvasRef}
      aria-hidden
      data-testid="dictation-wave"
      className={cn(
        "block h-12 w-full text-foreground transition-opacity duration-200 motion-reduce:transition-none",
        !stream && "opacity-40",
        className,
      )}
    />
  );
}
