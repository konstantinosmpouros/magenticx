import * as React from "react";

import { touchKeyOf } from "@/features/workflows/lib/touchKey";

/**
 * A key for a React Flow canvas that changes when the device's touch input
 * comes or goes — DevTools' device toolbar, a convertible's tablet mode.
 * React Flow's pan / zoom (d3-zoom) binds its touch listeners once, when the
 * canvas mounts, and only if the browser has touch then: a canvas mounted on
 * a desktop never pans by touch after the switch (the graph "freezes"). Keyed
 * on this, the canvas remounts and binds them again. Re-read on a resize and
 * when the pointer media query flips (the device toolbar does both).
 */
export function useTouchKey(): string {
  const [key, setKey] = React.useState(() => (typeof window === "undefined" ? "mouse:fine" : touchKeyOf(window)));
  React.useEffect(() => {
    const update = () => setKey(touchKeyOf(window));
    const query = typeof window.matchMedia === "function" ? window.matchMedia("(pointer: coarse)") : null;
    window.addEventListener("resize", update);
    query?.addEventListener?.("change", update);
    update();
    return () => {
      window.removeEventListener("resize", update);
      query?.removeEventListener?.("change", update);
    };
  }, []);
  return key;
}
