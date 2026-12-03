/*
 * Built from scratch: no ready-made component draws a costume (see
 * DisguisePart.tsx). The Phantom Boss: the lights go down. The orb dims to a
 * silhouette with a violet rim light (drawn UNDER the face, so the eyes stay
 * lit, and lit brighter by the `glow` face mode) under a very wide brim.
 */
import { DisguisePart, HatGradient } from "@/features/chat/components/private_pet_parts/DisguisePart";
import { CALM, EASE_IN_OUT, EASE_OUT, RIM } from "@/features/chat/lib/privatePetArt";
import type { PersonaArtProps } from "@/shared/lib/types";

/** The dimmed orb (between the orb and the face): it flickers for one act. */
export function PhantomBossUnder({ act, reduce, uid }: PersonaArtProps) {
  const dim = `${uid}-dim`;
  return (
    <DisguisePart
      variants={{
        hidden: { opacity: 0 },
        shown: { opacity: 1, transition: { duration: 0.4, ease: EASE_OUT } },
        gone: { opacity: 0, transition: { duration: 0.36, ease: EASE_OUT } },
        flicker: { opacity: [1, 0.1, 1, 0.35, 1], transition: { duration: 1.1, times: [0, 0.25, 0.5, 0.72, 1], ease: "linear" } },
      }}
      act={act}
      reduce={reduce}
    >
      <defs>
        <radialGradient id={dim} cx="50%" cy="45%" r="55%">
          <stop offset="0%" style={{ stopColor: "hsl(var(--companion-calm) / 0.86)" }} />
          <stop offset="100%" style={{ stopColor: "hsl(var(--companion-ink) / 0.97)" }} />
        </radialGradient>
      </defs>
      <circle cx="50" cy="50" r="48.6" style={{ fill: `url(#${dim})`, stroke: "hsl(var(--primary) / 0.55)", strokeWidth: 1.1 }} />
    </DisguisePart>
  );
}

/** The Phantom Boss's wide-brimmed hat (over the face), lowered slowly, no bounce. */
export function PhantomBossBody({ act, reduce, uid }: PersonaArtProps) {
  const hat = `${uid}-hat`;
  return (
    <>
      <defs>
        <HatGradient id={hat} />
      </defs>
      <DisguisePart
        variants={{
          hidden: { y: -30, opacity: 0 },
          shown: { y: 0, opacity: 1, transition: { delay: 0.2, duration: 0.4, ease: EASE_OUT } },
          gone: { y: -30, opacity: 0, transition: { duration: 0.4, ease: EASE_OUT } },
          turn: { rotate: [0, -4, -4, 4, 4, 0], transition: { duration: 2.2, times: [0, 0.15, 0.42, 0.57, 0.85, 1], ease: EASE_IN_OUT } },
          vanish: { opacity: [1, 0.12, 0.12, 1], transition: { duration: 1.7, times: [0, 0.22, 0.75, 1], ease: EASE_IN_OUT } },
        }}
        act={act}
        reduce={reduce}
        origin="50% 90%"
      >
        <path d="M 24 23 C 23 10 27 1 34 -3 C 42 -5.5 58 -5.5 66 -3 C 73 1 77 10 76 23 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.7 }} />
        <path d="M 24.5 15 C 40 17.5 60 17.5 75.5 15 L 76 22 C 60 24.5 40 24.5 24 22 Z" style={{ fill: CALM }} />
        <path d="M 24.8 16.2 C 40 18.6 60 18.6 75.2 16.2" style={{ fill: "none", stroke: "hsl(var(--primary) / 0.7)", strokeWidth: 0.5 }} />
        <path d="M -16 25 C -14 19 18 17 50 18 C 82 17 114 19 116 25 C 114 31 82 33.5 50 33.5 C 18 33.5 -14 31 -16 25 Z" style={{ fill: `url(#${hat})`, stroke: RIM, strokeWidth: 0.8 }} />
      </DisguisePart>
    </>
  );
}
