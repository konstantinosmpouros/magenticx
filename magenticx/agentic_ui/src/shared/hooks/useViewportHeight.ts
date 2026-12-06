import { useEffect, useState } from "react";

/**
 * The window's height in px, live. For layouts pinned in pixels within the
 * window (the welcome story pins its pet at one spot for every chapter).
 */
export function useViewportHeight(): number {
  const [height, setHeight] = useState(() => window.innerHeight);
  useEffect(() => {
    const onResize = () => setHeight(window.innerHeight);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return height;
}
