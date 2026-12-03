/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The Night Club Owner: a white fedora with a black band,
 * a white silk scarf, smug half-lidded eyes (a face mode, styles/
 * private-pet.css), a gold-tooth sparkle and, for one act, a velvet rope.
 */
import { DisguisePart } from "@/features/chat/components/private_pet_parts/DisguisePart";
import {
  CALM,
  EASE_IN_OUT,
  EASE_OUT,
  GOLD,
  GOLD_DEEP,
  RIM,
  SPARK,
  WHITE_HAT,
  WHITE_HAT_LOW,
  cameoVariants,
  hatVariants,
} from "@/features/chat/lib/privatePetArt";
import type { PersonaArtProps } from "@/shared/lib/types";

const HOLD = { times: [0, 0.3, 0.7, 1], ease: EASE_IN_OUT };

/** The gold tooth: a sparkle at the smile now and then (on the face, by the mouth). */
export function ClubOwnerFace({ act, reduce }: PersonaArtProps) {
  return (
    <g transform="translate(54 66.5)">
      <DisguisePart
        variants={cameoVariants("glint", {
          scale: [0, 1.15, 0],
          rotate: [0, 45, 90],
          opacity: [0, 1, 0],
          transition: { duration: 0.7, ease: EASE_IN_OUT },
        })}
        act={act}
        reduce={reduce}
      >
        <path d={SPARK} transform="scale(0.9)" style={{ fill: GOLD, filter: `drop-shadow(0 0 1.5px ${GOLD})` }} />
      </DisguisePart>
    </g>
  );
}

/** The Night Club Owner's scarf, rope and fedora (over the face). */
export function ClubOwnerBody({ act, reduce, uid }: PersonaArtProps) {
  const hat = `${uid}-hat`;
  const scarf = `${uid}-scarf`;
  return (
    <>
      <defs>
        <linearGradient id={hat} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" style={{ stopColor: WHITE_HAT }} />
          <stop offset="100%" style={{ stopColor: WHITE_HAT_LOW }} />
        </linearGradient>
        <linearGradient id={scarf} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" style={{ stopColor: WHITE_HAT }} />
          <stop offset="100%" style={{ stopColor: WHITE_HAT_LOW }} />
        </linearGradient>
      </defs>
      {/* The white silk scarf, round the bottom, one fringed end hanging. */}
      <DisguisePart
        variants={{
          hidden: { scaleX: 0.3, opacity: 0 },
          shown: { scaleX: 1, y: 0, rotate: 0, opacity: 1, transition: { delay: 0.1, duration: 0.36, ease: EASE_OUT } },
          gone: { scaleX: 0.3, opacity: 0, transition: { duration: 0.28, ease: EASE_OUT, delay: 0.1 } },
          scarf: { y: [0, -2.5, -2.5, 0], rotate: [0, -3, -3, 0], transition: { duration: 1, ...HOLD } },
        }}
        act={act}
        reduce={reduce}
      >
        <path d="M 66 83 C 71 92 69 100 73 109 L 83 106.5 C 79 98 81 90 77 81 Z" style={{ fill: `url(#${scarf})`, stroke: WHITE_HAT_LOW, strokeWidth: 0.6 }} />
        <path
          d="M 73.5 109 L 73 112 M 76.5 108.2 L 76.3 111.3 M 79.5 107.5 L 79.6 110.6 M 82.5 106.7 L 83 109.8"
          style={{ fill: "none", stroke: WHITE_HAT, strokeWidth: 0.8, strokeLinecap: "round" }}
        />
        <path d="M 5 73 C 26 86 74 86 95 73 L 97 81.5 C 76 96 24 96 3 81.5 Z" style={{ fill: `url(#${scarf})`, stroke: WHITE_HAT_LOW, strokeWidth: 0.6 }} />
        <path d="M 9 78 C 30 89 70 89 91 78" style={{ fill: "none", stroke: "hsl(var(--primary) / 0.3)", strokeWidth: 0.8 }} />
      </DisguisePart>
      {/* A velvet rope on gold posts, just for the "members only" act. */}
      <DisguisePart
        variants={cameoVariants("rope", {
          opacity: [0, 1, 1, 0],
          y: [6, 0, 0, 6],
          transition: { duration: 2.2, times: [0, 0.15, 0.85, 1], ease: EASE_IN_OUT },
        })}
        act={act}
        reduce={reduce}
      >
        <path d="M 13 90 Q 50 106 87 90" style={{ fill: "none", stroke: "hsl(var(--primary))", strokeWidth: 3.2, strokeLinecap: "round" }} />
        <path d="M 15 90.5 Q 50 104.5 85 90.5" style={{ fill: "none", stroke: "hsl(var(--primary-glow) / 0.7)", strokeWidth: 0.8 }} />
        {[11, 89].map((x) => (
          <g key={x}>
            <rect x={x - 1.6} y="86" width="3.2" height="18" rx="1.2" style={{ fill: GOLD, stroke: GOLD_DEEP, strokeWidth: 0.5 }} />
            <circle cx={x} cy="85.5" r="2.6" style={{ fill: GOLD, stroke: GOLD_DEEP, strokeWidth: 0.5 }} />
          </g>
        ))}
      </DisguisePart>
      {/* The white fedora with a black band, tipped to the right. */}
      <g transform="rotate(7 50 14)">
        <DisguisePart
          variants={hatVariants(14, { brush: { rotate: [0, 5, 5, 0], y: [0, -2, -2, 0], transition: { duration: 0.95, times: [0, 0.3, 0.65, 1], ease: EASE_IN_OUT } } })}
          act={act}
          reduce={reduce}
          origin="50% 90%"
        >
          <path d="M 24 13 C 23.5 2 25.5 -9 31 -16 C 36 -19.5 42 -15 50 -13.5 C 58 -15 64 -19.5 69 -16 C 74.5 -9 76.5 2 76 13 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 43.5 -14.5 Q 50 -9 56.5 -14.5" style={{ fill: "none", stroke: WHITE_HAT_LOW, strokeWidth: 1, strokeLinecap: "round" }} />
          <path d="M 24.3 5 C 40 7 60 7 75.7 5 L 76 13 C 60 15 40 15 24 13 Z" style={{ fill: CALM }} />
          <path
            d="M 3 15.5 C 2 11.5 12 10.5 22 11.5 C 36 13.5 64 13.5 78 11.5 C 88 10.5 98 11.5 97 15.5 C 96 20 80 22.5 50 22.5 C 20 22.5 4 20 3 15.5 Z"
            style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }}
          />
        </DisguisePart>
      </g>
    </>
  );
}
