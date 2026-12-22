/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The Don: a slanted fedora with a violet band, wraparound
 * shades and a rose on the lapel. Calm and in charge; it tips its hat.
 */
import { DisguisePart, HatGradient, LensGlint, LensGradient } from "@/features/chat/components/private_pet_parts/DisguisePart";
import {
  BAND,
  BAND_EDGE,
  CALM,
  EASE_IN_OUT,
  LEAF,
  MIRROR,
  RIM,
  ROSE,
  ROSE_DEEP,
  ROSE_LIGHT,
  SHEEN,
  hatVariants,
  popVariants,
  shadesVariants,
} from "@/features/chat/lib/privatePetArt";
import type { PersonaArtProps } from "@/shared/lib/types";

const LENS = "M 25 39.5 C 25 37.8 26.2 37 28 37 L 46.5 37 C 48 37 48.8 38.2 48.4 39.8 L 46.6 49 C 45.8 53.5 42.5 55.5 38 55.5 L 34.5 55.5 C 29.5 55.5 26.4 53 25.8 48.5 Z";

/** The Don's wraparound shades (on the face, riding with the eyes). */
export function DonFace({ act, reduce, uid }: PersonaArtProps) {
  const lens = `${uid}-lens`;
  const clip = `${uid}-clip`;
  return (
    <DisguisePart
      variants={shadesVariants({ over: { y: [0, 6, 6, 0], transition: { duration: 1.5, times: [0, 0.2, 0.8, 1], ease: EASE_IN_OUT } } })}
      act={act}
      reduce={reduce}
    >
      <defs>
        <LensGradient id={lens} />
        <clipPath id={clip}>
          <path d={LENS} />
          <path d={LENS} transform={MIRROR} />
        </clipPath>
      </defs>
      <path d="M 25.4 39.2 L 7.5 36.4 M 74.6 39.2 L 92.5 36.4" style={{ stroke: CALM, strokeWidth: 1.8, strokeLinecap: "round", fill: "none" }} />
      {[undefined, MIRROR].map((t, i) => (
        <g key={i} transform={t}>
          <path d={LENS} style={{ fill: `url(#${lens})`, stroke: CALM, strokeWidth: 1.5, strokeLinejoin: "round" }} />
          <path d="M 28 37.9 L 46.4 37.9" style={{ stroke: RIM, strokeWidth: 0.7, strokeLinecap: "round" }} />
        </g>
      ))}
      <path d="M 48.3 40.2 Q 50 38.6 51.7 40.2" style={{ stroke: CALM, strokeWidth: 1.8, fill: "none", strokeLinecap: "round" }} />
      <LensGlint clip={clip} act={act} reduce={reduce} />
    </DisguisePart>
  );
}

/** The Don's rose and fedora (over the face). */
export function DonBody({ act, reduce, uid }: PersonaArtProps) {
  const hat = `${uid}-hat`;
  return (
    <>
      <defs>
        <HatGradient id={hat} />
      </defs>
      {/* The rose on the lapel, lower right. */}
      <g transform="translate(76 77) scale(1.25)">
        <DisguisePart
          variants={popVariants(0.55, {
            rose: { scale: [1, 1.18, 1.18, 1], rotate: [0, -14, 10, 0], transition: { duration: 1.3, times: [0, 0.3, 0.7, 1], ease: EASE_IN_OUT } },
          })}
          act={act}
          reduce={reduce}
        >
          <ellipse cx="-4.3" cy="3.6" rx="3.8" ry="1.6" transform="rotate(-32 -4.3 3.6)" style={{ fill: LEAF }} />
          <ellipse cx="4.1" cy="4.2" rx="3.4" ry="1.5" transform="rotate(30 4.1 4.2)" style={{ fill: LEAF }} />
          <circle r="4.6" style={{ fill: ROSE_DEEP }} />
          <circle r="3.5" cy="-0.3" style={{ fill: ROSE }} />
          <path d="M -2.5 0.4 C -2.7 -2.6 2.6 -3.1 2.7 -0.1 C 2.8 2.4 -0.9 2.8 -1.1 0.5 C -1.2 -0.8 0.8 -1.2 0.9 0" style={{ fill: "none", stroke: ROSE_LIGHT, strokeWidth: 0.8, strokeLinecap: "round" }} />
        </DisguisePart>
      </g>
      {/* The fedora, at a slant. */}
      <g transform="rotate(-7 50 14)">
        <DisguisePart
          variants={hatVariants(-14, {
            tip: { y: [0, -8, -8, 0], rotate: [0, -12, -12, 0], transition: { duration: 0.95, times: [0, 0.32, 0.62, 1], ease: EASE_IN_OUT } },
          })}
          act={act}
          reduce={reduce}
          origin="50% 90%"
        >
          <path d="M 24 13 C 23.5 2 25.5 -9 31 -16 C 36 -19.5 42 -15 50 -13.5 C 58 -15 64 -19.5 69 -16 C 74.5 -9 76.5 2 76 13 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 43.5 -14.5 Q 50 -9 56.5 -14.5" style={{ fill: "none", stroke: CALM, strokeWidth: 1, strokeLinecap: "round" }} />
          <path d="M 30.5 8 C 30 -1 31.8 -8.5 35 -13" style={{ fill: "none", stroke: SHEEN, strokeWidth: 2, strokeLinecap: "round" }} />
          <path d="M 24.3 5 C 40 7 60 7 75.7 5 L 76 13 C 60 15 40 15 24 13 Z" style={{ fill: BAND }} />
          <path d="M 24.6 6.2 C 40 8.1 60 8.1 75.4 6.2" style={{ fill: "none", stroke: BAND_EDGE, strokeWidth: 0.6 }} />
          <path d="M 3 15.5 C 2 11.5 12 10.5 22 11.5 C 36 13.5 64 13.5 78 11.5 C 88 10.5 98 11.5 97 15.5 C 96 20 80 22.5 50 22.5 C 20 22.5 4 20 3 15.5 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
          <path d="M 8 14.2 C 22 13 40 15.2 50 15.2 C 60 15.2 78 13 92 14.2" style={{ fill: "none", stroke: SHEEN, strokeWidth: 0.8, strokeLinecap: "round" }} />
        </DisguisePart>
      </g>
    </>
  );
}
