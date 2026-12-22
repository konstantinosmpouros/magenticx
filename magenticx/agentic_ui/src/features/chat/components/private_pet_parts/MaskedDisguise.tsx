/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The Masked Incognito: no hat, a domino eye-mask tied on
 * one side and a dark collar popped up. The mask keeps slipping.
 */
import { DisguisePart, HatGradient } from "@/features/chat/components/private_pet_parts/DisguisePart";
import { CALM, EASE_BOUNCE, EASE_IN_OUT, EASE_OUT, MIRROR, RIM, SHEEN, collarVariants } from "@/features/chat/lib/privatePetArt";
import type { PersonaArtProps } from "@/shared/lib/types";

/** The mask's cut-out for one eye. */
const eyehole = (cx: number) => `M ${cx - 8} 46 a 8 11 0 1 0 16 0 a 8 11 0 1 0 -16 0 Z`;
const MASK = `M 14 44 C 14 34 26 31 37 33.5 C 43 35 47 37 50 37 C 53 37 57 35 63 33.5 C 74 31 86 34 86 44 C 86 53 78 59.5 68 58.5 C 60 58 55 52.5 50 52.5 C 45 52.5 40 58 32 58.5 C 22 59.5 14 53 14 44 Z ${eyehole(37)} ${eyehole(63)}`;
const FLAP = "M 9 61 C 20 59 35 62 52.5 69 L 52.5 99.5 C 33 99.5 17 93 10.5 84 C 7 77 7 67 9 61 Z";

/** The eye-mask (on the face, riding with the eyes). */
export function MaskedFace({ act, reduce, uid }: PersonaArtProps) {
  const felt = `${uid}-felt`;
  return (
    <g transform="rotate(-4 50 46)">
      <DisguisePart
        variants={{
          hidden: { scale: 0.4, rotate: -24, opacity: 0 },
          shown: { scale: 1, rotate: 0, y: 0, opacity: 1, transition: { delay: 0.1, duration: 0.36, ease: EASE_BOUNCE } },
          gone: { y: 14, rotate: 14, opacity: 0, transition: { duration: 0.32, ease: EASE_OUT } },
          // It slides down, and is put back.
          slip: { y: [0, 7, 7, 0], rotate: [0, 12, 12, 0], transition: { duration: 1.4, times: [0, 0.22, 0.7, 1], ease: EASE_IN_OUT } },
          // Lifted for a blink of a peek.
          lift: { y: [0, -7, -7, 0], rotate: [0, -5, -5, 0], transition: { duration: 1.3, times: [0, 0.25, 0.7, 1], ease: EASE_IN_OUT } },
        }}
        act={act}
        reduce={reduce}
        origin="85% 40%"
      >
        <defs>
          <HatGradient id={felt} />
        </defs>
        {/* The ties, trailing off the left side. */}
        <path d="M 15 42 C 8 40 4 42.5 -1 38.5 M 15 46.5 C 8 48 3 52 -2 53.5" style={{ fill: "none", stroke: CALM, strokeWidth: 2.2, strokeLinecap: "round" }} />
        <path d={MASK} style={{ fill: `url(#${felt})`, stroke: RIM, strokeWidth: 0.7, fillRule: "evenodd" }} />
        <path d="M 19 38.5 C 24 34 31 33 36 33.8" style={{ fill: "none", stroke: SHEEN, strokeWidth: 1.4, strokeLinecap: "round" }} />
      </DisguisePart>
    </g>
  );
}

/** The popped collar (over the face). */
export function MaskedBody({ act, reduce, uid }: PersonaArtProps) {
  const coat = `${uid}-coat`;
  return (
    <>
      <defs>
        <HatGradient id={coat} />
      </defs>
      <DisguisePart
        variants={collarVariants(0.2, {
          pop: { scaleY: [1, 1.1, 1.1, 1], y: [0, -2, -2, 0], transition: { duration: 0.8, times: [0, 0.3, 0.65, 1], ease: EASE_IN_OUT } },
        })}
        act={act}
        reduce={reduce}
        origin="50% 100%"
      >
        {[undefined, MIRROR].map((t, i) => (
          <g key={i} transform={t}>
            <path d={FLAP} style={{ fill: `url(#${coat})`, stroke: RIM, strokeWidth: 0.7, strokeLinejoin: "round" }} />
            <path d="M 15 67 C 24 69.5 33 73 41 79" style={{ fill: "none", stroke: SHEEN, strokeWidth: 0.9, strokeLinecap: "round" }} />
          </g>
        ))}
      </DisguisePart>
    </>
  );
}
