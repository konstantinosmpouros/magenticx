/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The Informant: a trench coat's collar turned up over the
 * mouth and a hat pulled low, so only the eyes peek out between them. No
 * glasses: its eyes dart around in plain sight.
 */
import { DisguisePart, HatGradient } from "@/features/chat/components/private_pet_parts/DisguisePart";
import {
  CALM,
  EASE_IN_OUT,
  MIRROR,
  RIM,
  SHEEN,
  STITCH,
  TRENCH_FOLD,
  TRENCH_LOW,
  TRENCH_TOP,
  collarVariants,
  hatVariants,
} from "@/features/chat/lib/privatePetArt";
import type { PersonaArtProps } from "@/shared/lib/types";

const FLAP = "M 9 58 C 20 56.5 35 59.5 52.5 66.5 L 52.5 99.5 C 33 99.5 17 93 10.5 83 C 7 76 7 65 9 58 Z";
const HOLD = { times: [0, 0.25, 0.75, 1], ease: EASE_IN_OUT };

/** The Informant's collar and hat (over the face). */
export function InformantBody({ act, reduce, uid }: PersonaArtProps) {
  const hat = `${uid}-hat`;
  const coat = `${uid}-coat`;
  return (
    <>
      <defs>
        <HatGradient id={hat} />
        <linearGradient id={coat} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: TRENCH_TOP }} />
          <stop offset="100%" style={{ stopColor: TRENCH_LOW }} />
        </linearGradient>
      </defs>
      {/* The trench coat's collar, turned up over the mouth. */}
      <DisguisePart
        variants={collarVariants(0.06, {
          tug: { scaleY: [1, 1.09, 1.09, 1], y: [0, -1.5, -1.5, 0], transition: { duration: 0.85, times: [0, 0.3, 0.65, 1], ease: EASE_IN_OUT } },
          duck: { scaleY: [1, 1.14, 1.14, 1], y: [0, -3, -3, 0], transition: { duration: 1.3, ...HOLD } },
        })}
        act={act}
        reduce={reduce}
        origin="50% 100%"
      >
        {[undefined, MIRROR].map((t, i) => (
          <g key={i} transform={t}>
            <path d={FLAP} style={{ fill: `url(#${coat})`, stroke: TRENCH_FOLD, strokeWidth: 0.8, strokeLinejoin: "round" }} />
            <path d="M 12 60.4 C 22 59 35 62 49.5 68" style={{ fill: "none", stroke: STITCH, strokeWidth: 0.55, strokeDasharray: "1.3 1.1", opacity: 0.7 }} />
            <path d="M 15 65 C 24 67.5 33 71 41 77 C 37 83 33 88 29 92" style={{ fill: "none", stroke: TRENCH_FOLD, strokeWidth: 1.1, strokeLinecap: "round", opacity: 0.8 }} />
          </g>
        ))}
        <circle cx="50" cy="88" r="1.7" style={{ fill: TRENCH_FOLD }} />
      </DisguisePart>
      {/* The hat, pulled low: the brim sits on the top of the eyes. */}
      <g transform="rotate(4 50 30)">
        <DisguisePart
          variants={hatVariants(10, {
            brim: { y: [0, 3.5, 3.5, 0], transition: { duration: 1.1, ...HOLD } },
            duck: { y: [0, 4.5, 4.5, 0], transition: { duration: 1.3, ...HOLD } },
          })}
          act={act}
          reduce={reduce}
          origin="50% 90%"
        >
          <path d="M 22 28 C 21 14 24 2 30 -4 C 36 -7 43 -3 50 -2.5 C 57 -3 64 -7 70 -4 C 76 2 79 14 78 28 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 43.5 -3.5 Q 50 1.5 56.5 -3.5" style={{ fill: "none", stroke: CALM, strokeWidth: 1, strokeLinecap: "round" }} />
          <path d="M 28.5 22 C 28 13 29.8 5 33 0" style={{ fill: "none", stroke: SHEEN, strokeWidth: 2, strokeLinecap: "round" }} />
          <path d="M 22.4 19 C 40 21 60 21 77.6 19 L 78 27 C 60 29.5 40 29.5 22 27 Z" style={{ fill: CALM }} />
          <path d="M 1 30 C 4 25 20 24 50 25.5 C 80 24 96 25 99 30 C 98 35 80 39.5 50 39.5 C 20 39.5 2 35 1 30 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 6 29.5 C 20 27.6 40 28.6 50 28.6 C 60 28.6 80 27.6 94 29.5" style={{ fill: "none", stroke: SHEEN, strokeWidth: 0.8, strokeLinecap: "round" }} />
        </DisguisePart>
      </g>
    </>
  );
}
