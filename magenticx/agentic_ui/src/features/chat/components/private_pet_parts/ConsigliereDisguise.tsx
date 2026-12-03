/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The Consigliere: browline glasses worn low (the tops of
 * the eyes show over them), one eyebrow raised, a small trilby with a
 * pinstripe band and a pinstripe bow tie.
 */
import { DisguisePart, HatGradient, LensGlint, LensGradient, PinstripePattern } from "@/features/chat/components/private_pet_parts/DisguisePart";
import {
  CALM,
  EASE_BOUNCE,
  EASE_IN_OUT,
  EASE_OUT,
  EYE,
  INK,
  MIRROR,
  RIM,
  SHEEN,
  hatVariants,
  popVariants,
  shadesVariants,
} from "@/features/chat/lib/privatePetArt";
import type { PersonaArtProps } from "@/shared/lib/types";

const LENS = "M 25 42.5 L 47.5 42.5 L 46.6 51.5 C 46 55 43.4 56.5 39.5 56.5 L 33 56.5 C 29 56.5 26.5 55 26 51.5 Z";
const PEEK = { duration: 1.5, times: [0, 0.2, 0.8, 1], ease: EASE_IN_OUT };
const BROW = { duration: 1.05, times: [0, 0.22, 0.75, 1], ease: EASE_IN_OUT };

/** The Consigliere's glasses and brows (on the face, riding with the eyes). */
export function ConsigliereFace({ act, reduce, uid }: PersonaArtProps) {
  const lens = `${uid}-lens`;
  const clip = `${uid}-clip`;
  return (
    <>
      {/* Browline glasses, sitting low: the tops of the eyes show over them. */}
      <DisguisePart variants={shadesVariants({ peek: { y: [0, 9, 9, 0], transition: PEEK } })} act={act} reduce={reduce}>
        <defs>
          <LensGradient id={lens} />
          <clipPath id={clip}>
            <path d={LENS} />
            <path d={LENS} transform={MIRROR} />
          </clipPath>
        </defs>
        <path d="M 25.4 43 L 8 40.5 M 74.6 43 L 92 40.5" style={{ stroke: CALM, strokeWidth: 1.5, strokeLinecap: "round", fill: "none" }} />
        {[undefined, MIRROR].map((t, i) => (
          <g key={i} transform={t}>
            <path d={LENS} style={{ fill: `url(#${lens})`, stroke: CALM, strokeWidth: 0.7, strokeLinejoin: "round" }} />
            {/* The browline: the heavy top bar. */}
            <path d="M 24.6 42.6 L 47.8 42.6" style={{ stroke: CALM, strokeWidth: 3, strokeLinecap: "round" }} />
            <path d="M 25.4 41.6 L 47 41.6" style={{ stroke: RIM, strokeWidth: 0.6, strokeLinecap: "round" }} />
          </g>
        ))}
        <path d="M 47.6 43 Q 50 41.5 52.4 43" style={{ stroke: CALM, strokeWidth: 1.6, fill: "none", strokeLinecap: "round" }} />
        <LensGlint clip={clip} act={act} reduce={reduce} />
      </DisguisePart>
      {/* The brows: the left level, the right arched (and, now and then, raised higher). */}
      <DisguisePart
        variants={{
          hidden: { y: 4, opacity: 0 },
          shown: { y: 0, opacity: 1, transition: { delay: 0.5, duration: 0.28, ease: EASE_OUT } },
          gone: { y: 3, opacity: 0, transition: { duration: 0.2 } },
        }}
        act={act}
        reduce={reduce}
      >
        <path d="M 30 33.2 Q 37 32 44 33" style={{ fill: "none", stroke: EYE, strokeWidth: 2, strokeLinecap: "round" }} />
      </DisguisePart>
      <DisguisePart
        variants={{
          hidden: { y: 4, opacity: 0 },
          shown: { y: 0, rotate: 0, opacity: 1, transition: { delay: 0.55, duration: 0.3, ease: EASE_BOUNCE } },
          gone: { y: 3, opacity: 0, transition: { duration: 0.2 } },
          brow: { y: [0, -4.5, -4.5, 0], rotate: [0, -9, -9, 0], transition: BROW },
          peek: { y: [0, -2.5, -2.5, 0], transition: PEEK },
        }}
        act={act}
        reduce={reduce}
        origin="20% 100%"
      >
        <path d="M 56 30.5 Q 63 24.5 70.5 28.5" style={{ fill: "none", stroke: EYE, strokeWidth: 2.2, strokeLinecap: "round", filter: `drop-shadow(0 0 1px ${EYE})` }} />
      </DisguisePart>
    </>
  );
}

/** The Consigliere's trilby and bow tie (over the face). */
export function ConsigliereBody({ act, reduce, uid }: PersonaArtProps) {
  const hat = `${uid}-hat`;
  const pin = `${uid}-pin`;
  return (
    <>
      <defs>
        <HatGradient id={hat} />
        <PinstripePattern id={pin} />
      </defs>
      {/* A pinstripe bow tie at the bottom. */}
      <g transform="translate(50 90)">
        <DisguisePart
          variants={popVariants(0.6, { tie: { rotate: [0, -16, 10, 0], transition: { duration: 1, times: [0, 0.35, 0.7, 1], ease: EASE_IN_OUT } } })}
          act={act}
          reduce={reduce}
        >
          <path d="M -1.5 0 L -10 -5 Q -12.2 0 -10 5 Z M 1.5 0 L 10 -5 Q 12.2 0 10 5 Z" style={{ fill: `url(#${pin})`, stroke: INK, strokeWidth: 0.7, strokeLinejoin: "round" }} />
          <rect x="-2.4" y="-2.8" width="4.8" height="5.6" rx="1.4" style={{ fill: CALM, stroke: RIM, strokeWidth: 0.5 }} />
        </DisguisePart>
      </g>
      {/* A small trilby with a pinstripe band, tipped to the right. */}
      <g transform="rotate(8 50 13)">
        <DisguisePart variants={hatVariants(14, { brow: { rotate: [0, 3, 3, 0], transition: BROW } })} act={act} reduce={reduce} origin="50% 90%">
          <path d="M 29 12 C 28.5 3 30 -6 34 -11 C 39 -13.5 44 -10 50 -9.5 C 56 -10 61 -13.5 66 -11 C 70 -6 71.5 3 71 12 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 44.5 -10.5 Q 50 -6 55.5 -10.5" style={{ fill: "none", stroke: CALM, strokeWidth: 1, strokeLinecap: "round" }} />
          <path d="M 34.5 7 C 34 0 35.4 -5 38 -9" style={{ fill: "none", stroke: SHEEN, strokeWidth: 1.8, strokeLinecap: "round" }} />
          <path d="M 29.2 4 C 42 6 58 6 70.8 4 L 71 12 C 58 14 42 14 29 12 Z" style={{ fill: `url(#${pin})`, stroke: INK, strokeWidth: 0.4 }} />
          <path d="M 13 14 C 12 10.5 22 10 30 11 C 42 12.5 58 12.5 70 11 C 78 10 88 10.5 87 14 C 86 18 72 20 50 20 C 28 20 14 18 13 14 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 13.4 14.6 C 16 17.6 30 19.4 50 19.4 C 70 19.4 84 17.6 86.6 14.6" style={{ fill: "none", stroke: SHEEN, strokeWidth: 0.9, strokeLinecap: "round" }} />
        </DisguisePart>
      </g>
    </>
  );
}
