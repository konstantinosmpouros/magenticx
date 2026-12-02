/*
 * Built from scratch: no ready-made component draws a scene's little objects.
 * They are inline SVG in the theme's orb glow colours, each outlined in an
 * edge colour so it reads on a light page as well as a dark one
 * (styles/pet-motion.css: --pet-edge, --pet-light).
 */
import { useId } from "react";

import { PET_SEEDS } from "@/shared/lib/pet-motion";

const glow = (n: 1 | 2 | 3, a = 1) => `hsl(var(--orb-glow-${n}) / ${a})`;
const light = (a = 1) => `hsl(var(--pet-light) / ${a})`;
const edge = (a = 1) => `hsl(var(--pet-edge) / ${a})`;
const SPARK = "M0 -10 C1.7 -1.7 1.7 -1.7 10 0 C1.7 1.7 1.7 1.7 0 10 C-1.7 1.7 -1.7 1.7 -10 0 C-1.7 -1.7 -1.7 -1.7 0 -10 Z";
const STAR = "M0 -10 L2.6 -3.6 L9.5 -3.1 L4.2 1.4 L5.9 8.1 L0 4.4 L-5.9 8.1 L-4.2 1.4 L-9.5 -3.1 L-2.6 -3.6 Z";

/** A soap bubble: a clear body with an iridescent rim and glints. */
function Bubble() {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="-50 -50 100 100">
      <defs>
        <radialGradient id={`${id}f`} cx="50%" cy="50%" r="50%">
          <stop offset="60%" style={{ stopColor: glow(2, 0.06) }} />
          <stop offset="88%" style={{ stopColor: glow(1, 0.28) }} />
          <stop offset="100%" style={{ stopColor: glow(3, 0.6) }} />
        </radialGradient>
        <linearGradient id={`${id}r`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" style={{ stopColor: glow(1) }} />
          <stop offset="50%" style={{ stopColor: glow(2) }} />
          <stop offset="100%" style={{ stopColor: glow(3) }} />
        </linearGradient>
      </defs>
      <circle r="47" fill="none" stroke={edge(0.35)} strokeWidth="1.2" />
      <circle r="46" fill={`url(#${id}f)`} stroke={`url(#${id}r)`} strokeWidth="2.6" />
      <ellipse cx="-17" cy="-21" rx="13" ry="6.5" transform="rotate(-38 -17 -21)" fill={light(0.95)} stroke={edge(0.15)} strokeWidth="0.6" />
      <circle cx="21" cy="23" r="3.6" fill={light(0.8)} />
      <path d="M 26 -30 A 40 40 0 0 1 36 -14" stroke={light(0.75)} strokeWidth="2.4" fill="none" strokeLinecap="round" />
    </svg>
  );
}

/** A bubble's pop: a ring and droplets flying out. */
function Pop() {
  return (
    <svg viewBox="-50 -50 100 100">
      <circle r="34" fill="none" stroke={glow(2)} strokeWidth="3" />
      {Array.from({ length: 8 }, (_, i) => {
        const a = (i / 8) * Math.PI * 2 + 0.2;
        return <circle key={i} cx={Math.cos(a) * 44} cy={Math.sin(a) * 44} r={i % 2 ? 2.6 : 3.4} fill={i % 3 ? glow(1) : glow(3)} />;
      })}
    </svg>
  );
}

/** A four-point sparkle with a light core. */
function Sparkle({ hue = 3 }: { hue?: 1 | 2 | 3 }) {
  return (
    <>
      <path d={SPARK} fill={glow(hue)} stroke={edge(0.4)} strokeWidth="0.8" strokeLinejoin="round" />
      <path d={SPARK} transform="scale(0.42)" fill={light(0.95)} />
    </>
  );
}

/** A burst of sparkles around a point (a catch, a pop, a wish). */
function Twinkles() {
  return (
    <svg viewBox="-50 -50 100 100">
      {Array.from({ length: 7 }, (_, i) => {
        const a = (i / 7) * Math.PI * 2 - Math.PI / 2;
        const r = i % 2 ? 30 : 40;
        return (
          <g key={i} transform={`translate(${Math.cos(a) * r} ${Math.sin(a) * r}) scale(${i % 2 ? 0.45 : 0.65})`}>
            <Sparkle hue={i % 3 === 0 ? 2 : 3} />
          </g>
        );
      })}
    </svg>
  );
}

/** A star with a trail behind it (the trail fades with --pet-trail). */
function Star() {
  const id = useId().replace(/:/g, "");
  return (
    <>
      <div className="pet-trail" />
      <svg className="pet-star" viewBox="-12 -12 24 24">
        <defs>
          <radialGradient id={`${id}s`} cx="45%" cy="40%" r="60%">
            <stop offset="0%" style={{ stopColor: light() }} />
            <stop offset="55%" style={{ stopColor: glow(3) }} />
            <stop offset="100%" style={{ stopColor: glow(2) }} />
          </radialGradient>
        </defs>
        <path d={STAR} fill={`url(#${id}s)`} stroke={edge(0.45)} strokeWidth="0.9" strokeLinejoin="round" />
      </svg>
    </>
  );
}

/** A balloon on a string, anchored by the string's end. */
function Balloon() {
  const id = useId().replace(/:/g, "");
  return (
    <svg viewBox="0 0 40 120">
      <defs>
        <radialGradient id={`${id}b`} cx="38%" cy="30%" r="75%">
          <stop offset="0%" style={{ stopColor: light(0.95) }} />
          <stop offset="22%" style={{ stopColor: glow(3) }} />
          <stop offset="100%" style={{ stopColor: glow(1) }} />
        </radialGradient>
      </defs>
      <path d="M 20 47 Q 23 62 18 78 Q 13 95 21 119" fill="none" stroke={edge(0.55)} strokeWidth="1.2" strokeLinecap="round" />
      <path
        d="M 20 2 C 35 2 39 16 38 24 C 37 35 27 44 20 46 C 13 44 3 35 2 24 C 1 16 5 2 20 2 Z"
        fill={`url(#${id}b)`}
        stroke={edge(0.35)}
        strokeWidth="0.9"
      />
      <path d="M 17 46 L 23 46 L 21.5 49.5 L 18.5 49.5 Z" fill={glow(1)} stroke={edge(0.35)} strokeWidth="0.6" />
      <ellipse cx="12" cy="14" rx="4" ry="7" transform="rotate(25 12 14)" fill={light(0.6)} />
    </svg>
  );
}

/** A dandelion clock: a stem and a puff of seeds (the puff fades when blown). */
function Dandelion() {
  return (
    <svg viewBox="-30 -40 60 110">
      <path d="M 0 68 Q -3 40 0 6" stroke={edge(0.5)} strokeWidth="2.2" fill="none" strokeLinecap="round" />
      <path d="M -1 52 Q -12 46 -16 36 Q -6 40 -1 48" fill={edge(0.32)} />
      <g data-pet-puff="" className="pet-puff">
        {Array.from({ length: 22 }, (_, i) => {
          const a = (i / 22) * Math.PI * 2;
          const x = Math.cos(a) * 17;
          const y = Math.sin(a) * 17;
          return (
            <g key={i}>
              <path d={`M 0 0 L ${x} ${y}`} stroke={edge(0.5)} strokeWidth="0.8" />
              <circle cx={x} cy={y} r="2.4" fill={light(0.9)} stroke={edge(0.55)} strokeWidth="0.6" />
            </g>
          );
        })}
      </g>
      <circle r="4.2" fill={glow(3)} stroke={edge(0.35)} strokeWidth="0.6" />
    </svg>
  );
}

/** One dandelion seed: its pappus like a tiny umbrella. */
function Seed() {
  return (
    <svg viewBox="-10 -12 20 26">
      <path d="M 0 12 L 0 -2" stroke={edge(0.65)} strokeWidth="0.9" />
      <ellipse cx="0" cy="12" rx="1.3" ry="2.2" fill={edge(0.7)} />
      {[-70, -45, -20, 0, 20, 45, 70].map((d) => (
        <g key={d} transform={`rotate(${d})`}>
          <path d="M 0 -2 L 0 -10" stroke={edge(0.6)} strokeWidth="0.7" strokeLinecap="round" />
          <circle cy="-10.5" r="1.1" fill={light(0.9)} stroke={edge(0.5)} strokeWidth="0.4" />
        </g>
      ))}
    </svg>
  );
}

/**
 * The stage's props, hidden until a scene places them (by their centre, in
 * stage px), plus the sparkles that orbit the pet while it is hovered. Every
 * prop is decorative.
 */
export function PetProps() {
  return (
    <div className="pet-props" aria-hidden="true">
      <div className="pet-orbit">
        {[1, 2, 3].map((n) => (
          <div key={n} className="pet-orbit-spark">
            <svg viewBox="-12 -12 24 24">
              <Sparkle hue={n === 2 ? 2 : 3} />
            </svg>
          </div>
        ))}
      </div>
      <div className="pet-prop" data-pet-prop="bubble">
        <Bubble />
      </div>
      <div className="pet-prop" data-pet-prop="pop">
        <Pop />
      </div>
      <div className="pet-prop" data-pet-prop="twinkles">
        <Twinkles />
      </div>
      <div className="pet-prop" data-pet-prop="star">
        <Star />
      </div>
      <div className="pet-prop" data-pet-prop="balloon">
        <Balloon />
      </div>
      <div className="pet-prop" data-pet-prop="dandelion">
        <Dandelion />
      </div>
      {Array.from({ length: PET_SEEDS }, (_, i) => (
        <div key={i} className="pet-prop" data-pet-prop={`seed-${i}`}>
          <Seed />
        </div>
      ))}
    </div>
  );
}
