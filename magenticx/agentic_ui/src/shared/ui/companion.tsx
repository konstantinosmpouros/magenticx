/*
 * Built from scratch: no ready-made component (shadcn, Radix, AI Elements,
 * shadcn.io) draws a character. It is made of our own pieces instead: the body
 * is the AI orb's artwork with its liquid shader (AnimatedLogo), the face and
 * effects are inline SVG, and the motion is styles/companion.css.
 */
import { useId, useRef, type CSSProperties } from "react";
import { useReducedMotion } from "framer-motion";
import { useTheme } from "next-themes";

import { useCompanionGaze } from "@/shared/hooks/useCompanionGaze";
import type { CompanionState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { AnimatedLogo } from "@/shared/ui/logo/animated-logo";
import { ORB_MOTION, type LiquidMode } from "@/shared/ui/logo/motion";
import { orbFor } from "@/styles/theme/themes";

/** The liquid inside the body for each state (shared/ui/logo/motion.ts). */
const LIQUID: Record<CompanionState, LiquidMode> = {
  idle: "idle",
  listening: "listening",
  thinking: "thinking",
  speaking: "speaking",
  happy: "speaking",
  surprised: "thinking",
  sleeping: "asleep",
};

/** How far the eyes travel at a full glance, in face units (the face is 100 wide). */
const GAZE_REACH = { x: 4.5, y: 3.5 };

type CompanionProps = {
  state?: CompanionState;
  /** Edge length in px (or any CSS length). Omit to size it with `className`. */
  size?: number | string;
  /** The eyes follow the pointer instead of glancing around. */
  followPointer?: boolean;
  /**
   * The body's artwork. Defaults to the active theme's orb; a custom agent
   * will bring its own.
   */
  artwork?: string;
  /** Read out as an image when set; otherwise the companion is decorative. */
  label?: string;
  className?: string;
};

/**
 * The assistant's animated companion: the Fluid Orb with a face — a small
 * glass creature that idles, listens, thinks, talks and reacts. Its body is
 * the orb's artwork with the liquid flowing inside (in the state's liquid
 * mode); on it, two glowing eyes that blink at natural intervals and glance
 * around (or follow the pointer), change shape with the mood (wide, narrowed,
 * smiling, closed), a mouth that talks, and cheeks that blush. Around it, each
 * state's own touch: sound arcs while listening, a thought bubble while
 * thinking, sparkles when happy, "z"s while asleep — nothing ever circles it.
 *
 * Every motion is CSS (styles/companion.css) on transform and opacity, its
 * amplitudes eased per state so a change never jumps; blinks and glances are
 * timers (useCompanionGaze). Under reduced motion it holds each state's pose.
 * Not placed in the app yet.
 */
export function Companion({
  state = "idle",
  size,
  followPointer = false,
  artwork,
  label,
  className,
}: CompanionProps) {
  const { resolvedTheme } = useTheme();
  const reduceMotion = useReducedMotion() ?? false;
  const rootRef = useRef<HTMLDivElement>(null);
  const { blinking, gaze } = useCompanionGaze({
    state,
    rootRef,
    followPointer,
    enabled: !reduceMotion,
  });

  const style = {
    "--companion-gx": `${gaze.x * GAZE_REACH.x}px`,
    "--companion-gy": `${gaze.y * GAZE_REACH.y}px`,
    ...(size === undefined
      ? {}
      : {
          width: typeof size === "number" ? `${size}px` : size,
          height: typeof size === "number" ? `${size}px` : size,
        }),
  } as CSSProperties;

  return (
    <div
      ref={rootRef}
      className={cn("companion", className)}
      data-state={state}
      data-blink={blinking ? "" : undefined}
      style={style}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <div className="companion-shadow">
        <div className="companion-shadow-float">
          <div className="companion-shadow-hop" />
        </div>
      </div>

      <div className="companion-body">
        <div className="companion-float">
          <div className="companion-hop">
            <div className="companion-talk">
              <div className="companion-jolt">
                <div className="companion-breathe">
                  <div className="companion-pose">
                    <AnimatedLogo
                      src={artwork ?? orbFor(resolvedTheme)}
                      motion={ORB_MOTION}
                      liquid={LIQUID[state]}
                      className="absolute inset-0 size-full"
                    />
                    <CompanionFace />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <CompanionEffects />
    </div>
  );
}

/**
 * The face, in the body's own 100x100 space (the orb fills about 95 of it).
 * Each eye holds all its shapes — the open pill, the smile arc, the closed
 * lid — and the state shows one; the open pill blinks in its own group so a
 * blink composes with the state's eye shape.
 */
function CompanionFace() {
  // One gradient per companion: ids are page-wide, and two companions sharing
  // one would break when the first unmounts.
  const eyeFill = `companion-eye-${useId().replace(/:/g, "")}`;
  return (
    <svg className="companion-face" viewBox="0 0 100 100" aria-hidden="true">
      <defs>
        <linearGradient id={eyeFill} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: "hsl(var(--companion-eye))" }} />
          <stop offset="100%" style={{ stopColor: "hsl(var(--companion-eye-low))" }} />
        </linearGradient>
      </defs>

      <g className="companion-blush">
        <ellipse cx="27" cy="60" rx="7.5" ry="4.2" />
        <ellipse cx="73" cy="60" rx="7.5" ry="4.2" />
      </g>

      <g className="companion-eyes">
        {[37, 63].map((x) => (
          <g key={x} transform={`translate(${x} 46)`}>
            <g className="companion-eye-shape">
              <g className="companion-eye-blink">
                <rect
                  className="companion-eye-open"
                  x="-6.5"
                  y="-10.5"
                  width="13"
                  height="21"
                  rx="6.5"
                  fill={`url(#${eyeFill})`}
                />
              </g>
            </g>
            <path className="companion-eye-happy" d="M -7 3 Q 0 -7 7 3" />
            <path className="companion-eye-closed" d="M -7 -0.5 Q 0 5.5 7 -0.5" />
          </g>
        ))}
      </g>

      <g className="companion-mouth" transform="translate(50 65)">
        <rect className="companion-mouth-talk" x="-5.5" y="-2.75" width="11" height="5.5" rx="2.75" />
        <ellipse className="companion-mouth-o" rx="3.6" ry="4.4" />
        <path className="companion-mouth-smile" d="M -6.5 -2 Q 0 4.5 6.5 -2" />
      </g>
    </svg>
  );
}

/**
 * The effects around the body, in the companion's own 100x100 box (the body
 * sits at its centre, 70 wide): each state shows its own group.
 */
function CompanionEffects() {
  const sparkle =
    "M0 -5 C0.8 -0.8 0.8 -0.8 5 0 C0.8 0.8 0.8 0.8 0 5 C-0.8 0.8 -0.8 0.8 -5 0 C-0.8 -0.8 -0.8 -0.8 0 -5 Z";
  return (
    <svg className="companion-fx" viewBox="0 0 100 100" aria-hidden="true">
      {/* Listening: sound arcs breathing out at both sides. */}
      <g className="companion-fx-listen">
        <path className="companion-arc companion-arc-1" d="M 86 41 Q 90.5 49 86 57" />
        <path className="companion-arc companion-arc-2" d="M 91 36.5 Q 97.5 49 91 61.5" />
        <path className="companion-arc companion-arc-1" d="M 14 41 Q 9.5 49 14 57" />
        <path className="companion-arc companion-arc-2" d="M 9 36.5 Q 2.5 49 9 61.5" />
      </g>

      {/* Thinking: a thought bubble rising at the top right. */}
      <g className="companion-fx-think">
        <circle className="companion-dot companion-dot-1" cx="72" cy="17" r="1.8" />
        <circle className="companion-dot companion-dot-2" cx="78.5" cy="11" r="2.6" />
        <circle className="companion-dot companion-dot-3" cx="87" cy="5.5" r="3.6" />
      </g>

      {/* Happy: sparkles twinkling around the head. Each is placed by its
          group: the twinkle's CSS transform would replace a transform on the
          path itself. */}
      <g className="companion-fx-happy">
        <g transform="translate(17 24)">
          <path className="companion-sparkle companion-sparkle-1" d={sparkle} />
        </g>
        <g transform="translate(84 20) scale(0.75)">
          <path className="companion-sparkle companion-sparkle-2" d={sparkle} />
        </g>
        <g transform="translate(88 62) scale(0.6)">
          <path className="companion-sparkle companion-sparkle-3" d={sparkle} />
        </g>
        <g transform="translate(12 60) scale(0.7)">
          <path className="companion-sparkle companion-sparkle-4" d={sparkle} />
        </g>
      </g>

      {/* Surprised: a burst of strokes over the head. */}
      <g className="companion-fx-surprise">
        <path className="companion-burst" d="M 50 4 L 50 9.5" />
        <path className="companion-burst" d="M 37 7 L 39.5 11.5" />
        <path className="companion-burst" d="M 63 7 L 60.5 11.5" />
      </g>

      {/* Sleeping: "z"s drifting up from the top right. */}
      <g className="companion-fx-sleep">
        <text className="companion-z companion-z-1" x="72" y="24">z</text>
        <text className="companion-z companion-z-2" x="72" y="24">z</text>
        <text className="companion-z companion-z-3" x="72" y="24">z</text>
      </g>
    </svg>
  );
}
