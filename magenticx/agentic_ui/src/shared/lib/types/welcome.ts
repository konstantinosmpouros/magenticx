import type { ComponentType } from "react";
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
 * - `story`   the story plays over the sky (over the sign-in page, a new account's first visit)
 * - `flying`  the story has ended: the app is mounting under the sky and the pet flies to its seat
 * - `tour`    the pet has landed: the spotlight tour runs over the workspace
 */
export type WelcomePhase = "idle" | "story" | "flying" | "tour";

/** A box on screen, in viewport pixels (a DOMRect without its methods). */
export type ScreenRect = { top: number; left: number; width: number; height: number };

/** One beat of the story: the card turning to dust, the four chapters, the flight in. */
export type WelcomeScene = "signing" | "hello" | "interests" | "theme" | "team" | "enter" | "done";

/** One answer to "What brings you here?". */
export type WelcomeInterest = {
  id: string;
  icon: LucideIcon;
  label: string;
  /** What to ask Omni for this interest, shown when Omni's star is tapped. */
  examples: string[];
};

/**
 * An icon drawn on a star of the welcome's last chapter. Wider than
 * `LucideIcon`: the app's own marks (AgentsIcon, PluginsIcon) and the
 * composer's voice-mode waveform (react-icons) are drawn there too.
 */
export type WelcomeIcon = ComponentType<{ className?: string }>;

/**
 * What a tapped star of the welcome's last chapter unfolds under its line:
 * two short lines — prompts to try (`quoted`, Omni's) or what you can do there.
 */
export type WelcomeDetail = {
  lines: string[];
  quoted?: boolean;
};

/**
 * One star of the last chapter's constellation around the pet: an area of
 * the workspace (Omni, your agents and knowledge, automations, plugins,
 * voice) with its one-line value.
 */
export type WelcomeArea = WelcomeDetail & {
  id: string;
  name: string;
  /** One short line under the name: what it is for. */
  line: string;
  icon: WelcomeIcon;
  /** One of the picked interests leads here: glows cyan and carries the "For you" mark. */
  forYou: boolean;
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
  /**
   * The Settings section this step opens before it is measured (its target is
   * inside Settings). Settings stays open when the tour ends there, and the
   * step has no Back: the step before it is hidden under the panel.
   */
  settings?: string;
  /** Only while the user has no active model provider (the step asks them to add one). */
  needsProvider?: boolean;
  /** The forward button's label on this step, when it is not "Next" / "Let's go". */
  cta?: string;
  /**
   * The page this step is on (`pathname` + `search`, e.g. `/automations?view=workflows`):
   * the tour goes there before it looks for the target (a Get started lesson).
   */
  route?: string;
  /**
   * The `data-tour` value of a control the tour presses before it looks for the
   * target (e.g. "New schedule", whose dialog holds the target). Pressed once,
   * and only while the target is not on screen yet.
   */
  click?: string;
  /** Light only the first drawn match (a value carried by every row, or by a phone and a desktop copy). */
  first?: boolean;
  /** Keep only the matches whose text contains this (one entry of several sharing a value). */
  text?: string;
};
