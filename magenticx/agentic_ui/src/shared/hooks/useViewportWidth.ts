import { useEffect, useState } from "react";

/**
 * The window's width in px, live. For layouts that place things in pixels
 * around a centre (the welcome's team constellation) or dock a card on narrow
 * screens (the tour), where a breakpoint flag (useIsMobile) is not enough.
 */
export function useViewportWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth);
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return width;
}
