import type { CSSProperties } from "react";
import { useTheme } from "next-themes";

import { cn } from "@/shared/lib/utils";
import { AnimatedLogo } from "@/shared/ui/logo/animated-logo";
import { ORB_MOTION, type LiquidMode } from "@/shared/ui/logo/motion";
import { orbFor } from "@/styles/theme/themes";

/**
 * What the orb is doing — also the mode of the liquid inside it. `idle` only
 * lets the liquid flow; `thinking` (the AI at work) pulses; `listening`
 * brightens with a ring breathing out while the liquid turns inward;
 * `speaking` swells in a speech-like rhythm with the liquid churning; `asleep`
 * (voice muted, or the session dropped) dims and the liquid all but stops.
 */
export type OrbState = LiquidMode;

type OrbProps = {
  state?: OrbState;
  /** Edge length in px (or any CSS length). Omit to size it with `className`. */
  size?: number | string;
  /** Read out as an image when set; otherwise the orb is decorative. */
  label?: string;
  className?: string;
};

/**
 * The AI orb: the active theme's Fluid Orb artwork (`orb` in themes.ts, the
 * same artwork as cybermem-gov) over a soft halo of its colours (--orb-glow-*
 * in its CSS), animated per state (styles/orb.css). Nothing circles it and it
 * never floats: inside the glass the liquid flows and swirls while the outline
 * stays (AnimatedLogo, a WebGL shader on the artwork's own pixels), in the
 * state's own liquid mode; a theme change crossfades the artwork. Every state
 * change eases over (the motion amplitudes are transitioned custom properties,
 * the glow layers cross-fade, the liquid's levels ease). Under reduced motion
 * it holds still and the glow alone tells the states apart.
 */
export function Orb({ state = "idle", size, label, className }: OrbProps) {
  const { resolvedTheme } = useTheme();
  const style: CSSProperties | undefined =
    size === undefined
      ? undefined
      : {
          width: typeof size === "number" ? `${size}px` : size,
          height: typeof size === "number" ? `${size}px` : size,
        };
  return (
    <div
      className={cn("orb", className)}
      data-state={state}
      style={style}
      {...(label ? { role: "img", "aria-label": label } : { "aria-hidden": true })}
    >
      <div className="orb-aura">
        <div className="orb-aura-spin" />
        <div className="orb-aura-think" />
        <div className="orb-aura-pulse" />
        <div className="orb-aura-voice" />
      </div>
      <div className="orb-body">
        <div className="orb-think">
          <div className="orb-listen">
            <div className="orb-speak">
              <AnimatedLogo
                src={orbFor(resolvedTheme)}
                motion={ORB_MOTION}
                liquid={state}
                className="absolute inset-0 size-full"
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
