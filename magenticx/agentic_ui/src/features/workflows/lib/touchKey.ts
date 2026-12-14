/**
 * Whether the browser can send touch events now (d3-zoom's own test:
 * `navigator.maxTouchPoints`, or `ontouchstart` on the window), and whether
 * the main pointer is coarse — as one key.
 */
export function touchKeyOf(win: Pick<Window, "navigator" | "matchMedia"> & object): string {
  const points = win.navigator?.maxTouchPoints ?? 0;
  const touch = points > 0 || "ontouchstart" in win;
  const coarse = typeof win.matchMedia === "function" && win.matchMedia("(pointer: coarse)").matches;
  return `${touch ? "touch" : "mouse"}:${coarse ? "coarse" : "fine"}`;
}
