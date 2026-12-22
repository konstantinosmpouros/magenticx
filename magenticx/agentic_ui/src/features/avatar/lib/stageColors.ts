/** The theme's tokens as three.js colours, for the parts of the space that follow the theme. */
import * as THREE from "three";

import { effectColors } from "@/features/avatar/lib/engine/effects";
import type { StageOptions } from "@/features/avatar/lib/engine/stage";

/** The browser resolves each token, whatever it is made of, on an element that is never seen. */
export function readStageColors(dark: boolean): StageOptions["colors"] {
  const probe = document.createElement("i");
  document.body.append(probe);
  const token = (name: string) => {
    probe.style.color = `hsl(var(--${name}))`;
    const [r, g, b] = (getComputedStyle(probe).color.match(/[\d.]+/g) ?? ["0", "0", "0"]).map(
      Number,
    );
    return new THREE.Color().setRGB(r / 255, g / 255, b / 255, THREE.SRGBColorSpace);
  };
  const page = token("background");
  const primary = token("primary");
  const ink = token("foreground");
  probe.remove();
  return { room: { page, primary, ink, dark }, effects: effectColors(primary) };
}
