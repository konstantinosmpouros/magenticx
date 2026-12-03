/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The Lookout: a newsboy cap and a newspaper held up in
 * front of the face, with two eye holes the eyes glance around in.
 */
import { DisguisePart, TweedPattern } from "@/features/chat/components/private_pet_parts/DisguisePart";
import { CALM, EASE_IN_OUT, PAPER, PAPER_SHADE, PRINT, RIM, SHEEN, TWEED, hatVariants, riseVariants } from "@/features/chat/lib/privatePetArt";
import type { PersonaArtProps } from "@/shared/lib/types";

/** An eye hole cut in the paper, around the eye at (cx, 46). */
const hole = (cx: number) => `M ${cx - 7.6} 46 a 7.6 9.2 0 1 0 15.2 0 a 7.6 9.2 0 1 0 -15.2 0 Z`;
const HOLES = `${hole(37)} ${hole(63)}`;

/** The Lookout's newspaper (on the face, so the eye holes stay on the eyes). */
export function LookoutFace({ act, reduce }: PersonaArtProps) {
  return (
    <DisguisePart
      variants={riseVariants(0.04, {
        lower: { y: [0, 24, 24, 0], transition: { duration: 1.9, times: [0, 0.18, 0.82, 1], ease: EASE_IN_OUT } },
        rustle: { rotate: [0, -3, 3, -2, 0], transition: { duration: 1, ease: EASE_IN_OUT } },
        pageturn: { scaleX: [1, 0.12, 1], transition: { duration: 0.7, times: [0, 0.5, 1], ease: EASE_IN_OUT } },
      })}
      act={act}
      reduce={reduce}
      origin="50% 100%"
    >
      <path
        d={`M -5 34.5 L 105 32.5 L 106.5 104 L -6.5 106 Z ${HOLES}`}
        style={{ fill: PAPER, stroke: PAPER_SHADE, strokeWidth: 0.8, fillRule: "evenodd", strokeLinejoin: "round" }}
      />
      {/* The fold, the headline, a photo and the columns: print, no words. */}
      <path d="M 50 33.5 L 50 105" style={{ stroke: PAPER_SHADE, strokeWidth: 0.6, opacity: 0.7 }} />
      <path d="M 3 61 L 97 59.6" style={{ stroke: PRINT, strokeWidth: 2.8, strokeLinecap: "round" }} />
      <rect x="55" y="65" width="38" height="15" rx="1" style={{ fill: PRINT, opacity: 0.55 }} />
      {[66, 70, 74, 78, 82, 86, 90, 94].map((y) => (
        <path key={y} d={`M 5 ${y + 0.4} L 45 ${y}`} style={{ stroke: PRINT, strokeWidth: 1, opacity: 0.75 }} />
      ))}
      {[85, 89, 93].map((y) => (
        <path key={y} d={`M 55 ${y} L 95 ${y - 0.4}`} style={{ stroke: PRINT, strokeWidth: 1, opacity: 0.75 }} />
      ))}
      <path d={HOLES} style={{ fill: "none", stroke: PAPER_SHADE, strokeWidth: 0.9 }} />
    </DisguisePart>
  );
}

/** The Lookout's newsboy cap (over the face). */
export function LookoutBody({ act, reduce, uid }: PersonaArtProps) {
  const tweed = `${uid}-tweed`;
  return (
    <>
      <defs>
        <TweedPattern id={tweed} />
      </defs>
      {/* A puffy crown in panels, a button on top, a short bill. */}
      <g transform="rotate(-6 50 20)">
        <DisguisePart variants={hatVariants(-12)} act={act} reduce={reduce} origin="50% 90%">
          <path d="M 11 21 C 7 6 28 -6 50 -6 C 72 -6 93 6 89 21 C 80 26 20 26 11 21 Z" style={{ fill: `url(#${tweed})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 50 -5 C 40 1 31 10 27 23.5 M 50 -5 L 50 25 M 50 -5 C 60 1 69 10 73 23.5" style={{ fill: "none", stroke: CALM, strokeWidth: 0.8, opacity: 0.8 }} />
          <path d="M 18 12 C 22 4 30 -1 38 -3" style={{ fill: "none", stroke: SHEEN, strokeWidth: 1.8, strokeLinecap: "round" }} />
          <circle cx="50" cy="-5" r="2.1" style={{ fill: TWEED, stroke: CALM, strokeWidth: 0.6 }} />
          <path d="M 22 22 C 34 27 66 27 78 22 C 78.5 28 68 32.5 50 32.5 C 32 32.5 21.5 28 22 22 Z" style={{ fill: CALM, stroke: RIM, strokeWidth: 0.7 }} />
        </DisguisePart>
      </g>
    </>
  );
}
