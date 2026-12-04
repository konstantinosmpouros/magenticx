import type { LucideIcon } from "lucide-react";

import type { CompanionState } from "./companion";

/**
 * The first-visit welcome's contracts (plan 49): the story told on the sign-in
 * sky (features/auth/components/welcome) and the pet-led tour over the
 * workspace (features/onboarding). The two meet only through `welcomeStore`.
 */

/**
 * Where the welcome is:
 * - `idle`    nothing is shown
 * - `story`   the story plays over the sky (on the sign-in page, or over the app on a replay)
 * - `flying`  the story has ended: the app is mounting under the sky and the pet flies to its seat
 * - `tour`    the pet has landed: the spotlight tour runs over the workspace
 */
export type WelcomePhase = "idle" | "story" | "flying" | "tour";

/** A box on screen, in viewport pixels (a DOMRect without its methods). */
export type ScreenRect = { top: number; left: number; width: number; height: number };

/** One beat of the story: the card turning to dust, the four chapters, the flight in. */
export type WelcomeScene = "signing" | "hello" | "interests" | "theme" | "team" | "enter" | "done";

/** One answer to "What brings you here?", and how it finds its agents. */
export type WelcomeInterest = {
  id: string;
  icon: LucideIcon;
  label: string;
  /** Lower-case words looked for in an agent's name and description. Empty: the everyday agent. */
  keywords: string[];
  /** What to ask an agent this interest picked, shown when its star is tapped. */
  examples: string[];
};

/** One star of the team constellation. */
export type WelcomeTeamMember = {
  id: string;
  name: string;
  description: string;
  icon: LucideIcon;
  /** Matched one of the picked interests: glows, and carries the "For you" mark. */
  forYou: boolean;
  /** The "your own agent" placeholder: an empty, dashed star. */
  own?: boolean;
  examples: string[];
};

/** The side of its target a tour card prefers. */
export type TourSide = "top" | "bottom" | "left" | "right";

/** A row of a tour card's list body (the workspace step). */
export type TourBodyRow = { icon: LucideIcon; name: string; what: string };

/** One step of the pet-led tour. */
export type TourStep = {
  id: string;
  /**
   * The `data-tour` value of the element(s) to light. Several elements with the
   * same value are lit as one box (the workspace links).
   */
  target: string;
  /** Narrows the target to these descendants of it (the chat list's labels and rows). */
  within?: string;
  title: string;
  body: string | TourBodyRow[];
  side?: TourSide;
  pet?: CompanionState;
  padding?: number;
  radius?: number;
  /** The sidebar this step talks about: opened (true) or closed (false) before it is measured. */
  sidebar?: boolean;
  /** Left out on a phone (the rail it points at is not on screen there). */
  desktopOnly?: boolean;
  /** Only on a phone: where the rail's contents went. */
  phoneOnly?: boolean;
};
