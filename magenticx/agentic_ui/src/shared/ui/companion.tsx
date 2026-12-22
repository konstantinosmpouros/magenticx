/*
 * Built from scratch: no ready-made component (shadcn, Radix, AI Elements,
 * shadcn.io) draws a character. It is made of our own pieces instead: the body
 * is the AI orb's artwork with its liquid shader (AnimatedLogo, the liquid
 * calmed behind the face), the face and effects are inline SVG, and the motion
 * is styles/companion.css.
 */
import { useId, useRef, type CSSProperties, type ReactNode } from "react";
import { useReducedMotion } from "framer-motion";
import { useTheme } from "next-themes";

import { useCompanionGaze } from "@/shared/hooks/useCompanionGaze";
import type { CompanionGaze, CompanionOverlay, CompanionState } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { AnimatedLogo } from "@/shared/ui/logo/animated-logo";
import { COMPANION_MOTION, type LiquidMode } from "@/shared/ui/logo/motion";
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
  waking: "idle",
  muted: "idle",
  sad: "asleep",
};

/** How far the eyes travel at a full glance, in face units (the face is 100 wide). */
const GAZE_REACH = { x: 4.5, y: 3.5 };
/** Watching the user type: eyes down, towards the composer below. */
const WATCH_GAZE: CompanionGaze = { x: -0.15, y: 1 };

type CompanionProps = {
  state?: CompanionState;
  /** Edge length in px (or any CSS length). Omit to size it with `className`. */
  size?: number | string;
  /** The eyes follow the pointer instead of glancing around. */
  followPointer?: boolean;
  /**
   * An icon-sized companion (panel headers, the reply's transition): the body
   * fills the box, with no shadow and no effects around it.
   */
  compact?: boolean;
  /** The orb's halo behind the body, pulsing with the state (the big placements). */
  glow?: boolean;
  /**
   * A live sound level drives it: the caller sets `--voice-level` (0..1) each
   * frame on the elements marked `data-voice-level` inside it (not on an
   * ancestor: see companion.css § Reactive), and the mouth, halo and listening
   * arcs follow it instead of their own loops (voice mode).
   */
  reactive?: boolean;
  /**
   * Compact and thinking: three dots pulse beside it, like someone typing
   * (the reply's transition; a panel header leaves them off).
   */
  dots?: boolean;
  /** The user is typing below it: it leans in and watches the text. */
  watching?: boolean;
  /**
   * The realtime voice it speaks with (shared/lib/consts/voice.ts ids): each
   * voice gives it its own way of talking (styles/companion.css § Voices).
   */
  voice?: string;
  /**
   * The body's artwork. Defaults to the active theme's orb; a custom agent
   * will bring its own.
   */
  artwork?: string;
  /** Read out as an image when set; otherwise the companion is decorative. */
  label?: string;
  /**
   * Things drawn over it in its body's space, moving with the body: a
   * private chat's persona disguise (features/chat GreetingPet). Each slot
   * renders only when given, so a companion without one is unchanged.
   */
  overlay?: CompanionOverlay;
  className?: string;
};

/**
 * The assistant's animated companion: the Fluid Orb with a face — a small
 * glass creature that idles, listens, thinks, talks and reacts. Its body is
 * the orb's artwork with the liquid flowing inside (in the state's liquid
 * mode); on it, two glowing eyes that blink at natural intervals and glance
 * around (or follow the pointer), change shape with the mood (wide, narrowed,
 * smiling, closed, drooping), a mouth that talks, and cheeks that blush.
 * Around it, each state's own touch: sound arcs while listening, a thought
 * bubble while thinking, sparkles when happy, "z"s while asleep, signal arcs
 * while waking, a mic-off sign when muted, a rain cloud when sad — nothing
 * ever circles it.
 *
 * Behind the face the liquid is calmed and darkened (COMPANION_MOTION's
 * `calm`), so the face reads on any colour of the orb.
 *
 * Every motion is CSS (styles/companion.css) on transform and opacity, its
 * amplitudes eased per state so a change never jumps; blinks and glances are
 * timers (useCompanionGaze). On a pet stage (shared/ui/pet-stage.tsx) the
 * pet-motion engine plays acts and scenes on its marked layers
 * (`data-pet-part`: body, face, shadow, aura). Compact and thinking, it still
 * works visibly (a bob, a sway, pondering glances, a breathing ring).
 * Under reduced motion it holds each state's pose.
 * It is the assistant's pet: voice mode, the new chat's greeting, the reply's
 * transition and the Plan and Agent map panels.
 */
export function Companion({
  state = "idle",
  size,
  followPointer = false,
  compact = false,
  glow = false,
  reactive = false,
  dots = false,
  watching = false,
  voice,
  artwork,
  label,
  overlay,
  className,
}: CompanionProps) {
  const { resolvedTheme } = useTheme();
  const reduceMotion = useReducedMotion() ?? false;
  const rootRef = useRef<HTMLDivElement>(null);
  const { blinking, gaze } = useCompanionGaze({
    state,
    rootRef,
    followPointer: followPointer && !watching,
    enabled: !reduceMotion,
  });
  const eyes = watching && state === "idle" ? WATCH_GAZE : gaze;

  const style: CSSProperties =
    size === undefined
      ? {}
      : {
          width: typeof size === "number" ? `${size}px` : size,
          height: typeof size === "number" ? `${size}px` : size,
        };

  return (
    <div
      ref={rootRef}
      className={cn("companion", className)}
      data-state={state}
      data-blink={blinking ? "" : undefined}
      data-compact={compact ? "" : undefined}
      data-reactive={reactive ? "" : undefined}
      data-watching={watching && state === "idle" ? "" : undefined}
      data-voice={voice}
      style={style}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      {glow ? (
        <div className="companion-aura" data-pet-part="aura" data-voice-level="">
          <div className="companion-aura-spin" />
          <div className="companion-aura-think" />
          <div className="companion-aura-pulse" />
          <div className="companion-aura-voice" />
        </div>
      ) : null}

      {compact ? null : (
        <div className="companion-shadow" data-pet-part="shadow">
          <div className="companion-shadow-float companion-layer">
            <div className="companion-shadow-hop companion-layer" />
          </div>
        </div>
      )}

      <div className="companion-body">
        {/* The motion layers carry `companion-layer`: the state's amplitudes
            are set on them, not inherited from the root (companion.css). */}
        <div className="companion-float companion-layer">
          <div className="companion-hop companion-layer">
            <div className="companion-talk companion-layer">
              <div className="companion-sway companion-layer">
                <div className="companion-jolt companion-layer" data-pet-part="jolt">
                  <div className="companion-breathe companion-layer" data-voice-level="">
                    {/* data-pet-vars: a pet stage's rig writes the head lean here. */}
                    <div className="companion-pose" data-pet-vars="">
                      <div className="companion-act" data-pet-part="body">
                        <AnimatedLogo
                          src={artwork ?? orbFor(resolvedTheme)}
                          motion={COMPANION_MOTION}
                          liquid={LIQUID[state]}
                          className="absolute inset-0 size-full"
                        />
                        {/* The shader's calm patch, for the still image (small,
                            reduced motion, no WebGL): hidden once it draws. */}
                        <div className="companion-calm" />
                        {overlay?.under ? <OverlayLayer>{overlay.under}</OverlayLayer> : null}
                        <CompanionFace gaze={eyes}>{overlay?.face}</CompanionFace>
                        {overlay?.body ? <OverlayLayer>{overlay.body}</OverlayLayer> : null}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {compact ? null : <CompanionEffects />}
      {compact && dots ? (
        <span className="companion-dots">
          <span />
          <span />
          <span />
        </span>
      ) : null}
    </div>
  );
}

/**
 * The face, in the body's own 100x100 space (the orb fills about 95 of it).
 * Each eye holds all its shapes — the open pill, the smile arc, the closed
 * lid — and the state (or an act) shows one; the open pill blinks in its own
 * group so a blink composes with the state's eye shape. Brows show only when
 * sad; the mouth has a shape per mood. An overlay's face slot (`children`)
 * is drawn last, over the eyes.
 *
 * The glance (`gaze`) is written as --companion-gx/gy on the eyes' group, the
 * only element that reads it, so a glance restyles the eyes and not the whole
 * pet. On a pet stage the rig writes its own gaze there too (data-pet-vars).
 */
function CompanionFace({ gaze, children }: { gaze: CompanionGaze; children?: ReactNode }) {
  // One gradient per companion: ids are page-wide, and two companions sharing
  // one would break when the first unmounts.
  const eyeFill = `companion-eye-${useId().replace(/:/g, "")}`;
  return (
    <svg className="companion-face" data-pet-part="face" viewBox="0 0 100 100" aria-hidden="true">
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

      <g className="companion-brows">
        <path className="companion-brow" d="M 31 32.5 Q 37 31 43 28.5" />
        <path className="companion-brow" d="M 57 28.5 Q 63 31 69 32.5" />
      </g>

      <g
        className="companion-eyes"
        data-pet-vars=""
        style={
          {
            "--companion-gx": `${gaze.x * GAZE_REACH.x}px`,
            "--companion-gy": `${gaze.y * GAZE_REACH.y}px`,
          } as CSSProperties
        }
      >
        {(["l", "r"] as const).map((side) => (
          <g
            key={side}
            className={`companion-eye-${side}`}
            transform={`translate(${side === "l" ? 37 : 63} 46)`}
          >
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
        <rect
          className="companion-mouth-talk"
          data-voice-level=""
          x="-5.5"
          y="-2.75"
          width="11"
          height="5.5"
          rx="2.75"
        />
        <ellipse className="companion-mouth-o" rx="3.6" ry="4.4" />
        <path className="companion-mouth-smile" d="M -6.5 -2 Q 0 4.5 6.5 -2" />
        <path className="companion-mouth-frown" d="M -6 2.5 Q 0 -3.5 6 2.5" />
        <path className="companion-mouth-zip" d="M -7 0 L 7 0 M -3.5 -2 L -3.5 2 M 0 -2 L 0 2 M 3.5 -2 L 3.5 2" />
      </g>

      {/* An overlay's face slot: drawn over the eyes and moving with them. */}
      {children}
    </svg>
  );
}

/** One of the overlay's layers over the body, in the face's 100x100 space. */
function OverlayLayer({ children }: { children: ReactNode }) {
  return (
    <svg className="companion-overlay" viewBox="0 0 100 100" aria-hidden="true">
      {children}
    </svg>
  );
}

/**
 * The effects around the body, in the companion's own 100x100 box (the body
 * sits at its centre, 70 wide): each state shows its own group, and a voice
 * shows its own while speaking.
 */
function CompanionEffects() {
  const sparkle =
    "M0 -5 C0.8 -0.8 0.8 -0.8 5 0 C0.8 0.8 0.8 0.8 0 5 C-0.8 0.8 -0.8 0.8 -5 0 C-0.8 -0.8 -0.8 -0.8 0 -5 Z";
  const twinkle = "M0 -3.5 L0.7 -0.7 L3.5 0 L0.7 0.7 L0 3.5 L-0.7 0.7 L-3.5 0 L-0.7 -0.7 Z";
  const note = "M 0.4 0 L 0.4 -7.5 L 4.9 -9 L 4.9 -2";
  return (
    <svg className="companion-fx" viewBox="0 0 100 100" aria-hidden="true">
      {/* Listening: sound arcs breathing out at both sides. */}
      <g className="companion-fx-listen" data-voice-level="">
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

      {/* Happy (and the sparkle act): sparkles twinkling around the head. Each
          is placed by its group: the twinkle's CSS transform would replace a
          transform on the path itself. */}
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
        {/* eslint-disable-next-line no-restricted-syntax -- a drawn glyph, not words */}
        <text className="companion-z companion-z-1" x="72" y="24">z</text>
        {/* eslint-disable-next-line no-restricted-syntax -- a drawn glyph, not words */}
        <text className="companion-z companion-z-2" x="72" y="24">z</text>
        {/* eslint-disable-next-line no-restricted-syntax -- a drawn glyph, not words */}
        <text className="companion-z companion-z-3" x="72" y="24">z</text>
      </g>

      {/* Waking (voice connecting): signal arcs lighting up over the head. */}
      <g className="companion-fx-wake">
        <circle className="companion-signal companion-signal-0" cx="50" cy="11.5" r="1.4" />
        <path className="companion-signal companion-signal-1" d="M 45.5 8.5 Q 50 5.5 54.5 8.5" />
        <path className="companion-signal companion-signal-2" d="M 41.5 5 Q 50 -0.5 58.5 5" />
        <path className="companion-signal companion-signal-3" d="M 37.5 1.5 Q 50 -6.5 62.5 1.5" />
      </g>

      {/* Muted: a mic-off sign at the top right. */}
      <g className="companion-fx-muted">
        <g className="companion-mic" transform="translate(84 19)">
          <rect x="-2.4" y="-6" width="4.8" height="8" rx="2.4" />
          <path d="M -4.4 -0.5 Q -4.4 5 0 5 Q 4.4 5 4.4 -0.5 M 0 5 L 0 7.8" />
          <path className="companion-mic-slash" d="M -5.5 -6.5 L 5.5 7.5" />
        </g>
      </g>

      {/* Sad (voice failed): a little rain cloud with falling drops. */}
      <g className="companion-fx-sad">
        <path
          className="companion-cloud"
          d="M 72 15 Q 72 9.5 77.5 10 Q 79.5 5.5 84.5 7 Q 89.5 6.5 90 11.5 Q 94 12.5 93 16 Q 92 18 89 18 L 75 18 Q 72 18 72 15 Z"
        />
        <path className="companion-drop companion-drop-1" d="M 77 21 L 76 24" />
        <path className="companion-drop companion-drop-2" d="M 83 21 L 82 24" />
        <path className="companion-drop companion-drop-3" d="M 89 21 L 88 24" />
      </g>

      {/* Voices, while speaking: Echo's rings, Ballad's notes, Coral's
          sparkles, Shimmer's twinkles (styles/companion.css § Voices). */}
      <g className="companion-fx-voice">
        <g className="companion-voice-echo">
          <circle className="companion-ring companion-ring-1" cx="50" cy="49" r="35" />
          <circle className="companion-ring companion-ring-2" cx="50" cy="49" r="35" />
        </g>
        <g className="companion-voice-ballad">
          {[
            [83, 32, 1],
            [12, 38, 0.8],
          ].map(([x, y, scale], i) => (
            <g key={i} transform={`translate(${x} ${y}) scale(${scale})`}>
              <g className={`companion-note companion-note-${i + 1}`}>
                <path d={note} />
                <ellipse cx="-1.5" cy="0" rx="2" ry="1.6" />
                <ellipse cx="3" cy="-2" rx="2" ry="1.6" />
              </g>
            </g>
          ))}
        </g>
        <g className="companion-voice-coral">
          <g transform="translate(15 28) scale(0.8)">
            <path className="companion-sparkle companion-sparkle-1" d={sparkle} />
          </g>
          <g transform="translate(86 30) scale(0.65)">
            <path className="companion-sparkle companion-sparkle-2" d={sparkle} />
          </g>
          <g transform="translate(85 66) scale(0.55)">
            <path className="companion-sparkle companion-sparkle-3" d={sparkle} />
          </g>
        </g>
        <g className="companion-voice-shimmer">
          {[
            [20, 18],
            [80, 14],
            [92, 44],
            [8, 46],
            [26, 78],
            [76, 80],
          ].map(([x, y], i) => (
            <g key={i} transform={`translate(${x} ${y})`}>
              <path className={`companion-twinkle companion-twinkle-${i + 1}`} d={twinkle} />
            </g>
          ))}
        </g>
      </g>
    </svg>
  );
}
