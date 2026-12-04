import { flushSync } from "react-dom";

/** How long the "after" snapshot waits for React to draw the new theme (the pet's new orb). */
const SNAPSHOT_WAIT_MS = 80;

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => Promise<void>) => unknown;
};

/**
 * Switches the theme smoothly: a View Transition crossfades the whole screen
 * (sky, pet, colours) from the old theme to the new one instead of the
 * colours jumping; the pace lives in styles/welcome.css.
 *
 * Inside the update callback the theme is set through next-themes (`setTheme`,
 * flushed so the render starts now) and the "after" snapshot waits on a TIMER:
 * the browser pauses animation frames while a transition prepares, so waiting
 * on requestAnimationFrame there would never resolve. Without View
 * Transitions, or under reduced motion, it just switches.
 */
export function switchTheme(setTheme: (theme: string) => void, theme: string, reduceMotion: boolean) {
  const doc = document as ViewTransitionDocument;
  if (reduceMotion || typeof doc.startViewTransition !== "function") {
    setTheme(theme);
    return;
  }
  doc.startViewTransition(() => {
    flushSync(() => setTheme(theme));
    return new Promise<void>((done) => window.setTimeout(done, SNAPSHOT_WAIT_MS));
  });
}
