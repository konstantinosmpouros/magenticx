/**
 * When a work card may move, and how: its surface watches whether the card is
 * on screen and says so to everything inside it. Off screen nothing moves: the
 * loops of its scene stop (`data-still`, styles/cards.css), a change lands at
 * once instead of playing unseen, and the seconds do not tick.
 */
import { createContext, useContext, useEffect, useState, type RefObject } from "react";
import { useReducedMotion, type Transition } from "framer-motion";

/** How far outside the view a card already moves, so it is never caught standing still. */
const NEAR_MARGIN = "80px 0px";

/** Whether the card around is on screen; true where nothing says otherwise. */
export const CardOnScreenContext = createContext(true);

export const useCardOnScreen = (): boolean => useContext(CardOnScreenContext);

/** Whether `box` is on screen, or near it. Without IntersectionObserver it always is. */
export function useOnScreen(box: RefObject<HTMLElement>): boolean {
  const [onScreen, setOnScreen] = useState(true);
  useEffect(() => {
    const node = box.current;
    if (!node || typeof IntersectionObserver === "undefined") return undefined;
    const observer = new IntersectionObserver(
      (entries) => setOnScreen(entries[entries.length - 1]?.isIntersecting ?? true),
      { rootMargin: NEAR_MARGIN },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [box]);
  return onScreen;
}

const AT_ONCE: Transition = { duration: 0 };

/** `transition`, or none at all: the card is off screen, or the reader asked for less motion. */
export function useCardTransition(): (transition: Transition) => Transition {
  const onScreen = useCardOnScreen();
  const still = useReducedMotion() || !onScreen;
  return (transition) => (still ? AT_ONCE : transition);
}
