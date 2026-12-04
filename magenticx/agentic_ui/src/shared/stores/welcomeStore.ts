import { create } from "zustand";

import type { ScreenRect, WelcomePhase } from "@/shared/lib/types";

/**
 * Welcome store — the one flag the first-visit welcome (plan 49) runs on.
 *
 * The story is started by the sign-in page (or by Help → "Replay the welcome")
 * and drawn by an overlay mounted above the routes, so it survives the move
 * from `/login` into the chat; the tour is drawn by the workspace shell. They
 * never pass props to each other: each reads `phase` here.
 *
 *   idle ──start()/replay()──▶ story ──fly()──▶ flying ──land()──▶ tour ──finishTour()──▶ idle
 *
 * `skip()` drops everything back to idle from any phase (the account went
 * away, or the welcome must not continue). Out-of-order calls are ignored, so
 * a double click or a late timer can never move the welcome backwards.
 */
export type WelcomeState = {
  phase: WelcomePhase;
  /** The interests picked in the story ("What brings you here?"), by id. */
  interests: string[];
  /**
   * Where the sign-in card was when it turned to stardust: the dust rises out
   * of that box. Null on a replay (there is no card) or under reduced motion.
   */
  dustFrom: ScreenRect | null;
  /** Starts the story from the sign-in page, the card dissolving at `dustFrom`. */
  start: (dustFrom?: ScreenRect | null) => void;
  /** Starts the story again for someone already in the app (Help menu). */
  replay: () => void;
  toggleInterest: (id: string) => void;
  /** The story is over ("Take me in", Skip intro, Esc): the pet flies to the chat. */
  fly: () => void;
  /** The pet has landed on the chat's greeting pet: the tour begins. */
  land: () => void;
  /** The tour ended (its last step, ✕, Skip or Esc). */
  finishTour: () => void;
  /** Abandons the welcome wherever it is. */
  skip: () => void;
};

export const useWelcomeStore = create<WelcomeState>()((set, get) => ({
  phase: "idle",
  interests: [],
  dustFrom: null,
  start: (dustFrom = null) => {
    if (get().phase !== "idle") return;
    set({ phase: "story", interests: [], dustFrom });
  },
  replay: () => {
    if (get().phase !== "idle") return;
    set({ phase: "story", interests: [], dustFrom: null });
  },
  toggleInterest: (id) =>
    set((s) => ({
      interests: s.interests.includes(id) ? s.interests.filter((x) => x !== id) : [...s.interests, id],
    })),
  fly: () => {
    if (get().phase === "story") set({ phase: "flying" });
  },
  land: () => {
    if (get().phase === "flying") set({ phase: "tour", dustFrom: null });
  },
  finishTour: () => {
    if (get().phase === "tour") set({ phase: "idle" });
  },
  skip: () => set({ phase: "idle", dustFrom: null }),
}));
