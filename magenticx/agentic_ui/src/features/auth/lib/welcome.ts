import { BarChart3, Code2, Compass, Map as MapIcon, PenLine, Search, Sparkles, Workflow } from "lucide-react";
import type { ParseKeys, TFunction } from "i18next";
import { PiWaveformBold } from "react-icons/pi";

import type { Agent, UserProfile, WelcomeArea, WelcomeInterest, WelcomeScene } from "@/shared/lib/types";
import { AgentsIcon } from "@/shared/ui/agents-icon";
import { PluginsIcon } from "@/shared/ui/plugins-icon";

/**
 * The welcome story's words and its last chapter's constellation. The words are
 * "auth" catalogue keys (plan 54), resolved at render by the caller's `t`. The
 * story itself is features/auth/components/welcome.
 */

/** A key of the "auth" catalogue: labels below are stored as keys, never as text. */
export type AuthKey = ParseKeys<"auth">;

/** A theme's name in the interface language (the registry's label is the fallback). */
export const themeNameKey = (themeId: string) => `welcome.themes.${themeId}` as AuthKey;

/** The four chapters, in order; the dots at the bottom count these. */
export const WELCOME_CHAPTERS: WelcomeScene[] = ["hello", "interests", "theme", "team"];

/** Where each chapter's button leads. */
export const NEXT_SCENE: Partial<Record<WelcomeScene, WelcomeScene>> = {
  hello: "interests",
  interests: "theme",
  theme: "team",
  team: "enter",
};

/** How long the sign-in card takes to turn to stardust before the story starts. */
export const DUST_MS = 1500;
/** The pause on the sign-in page, back from Microsoft, before the card dissolves. */
export const BACK_PAUSE_MS = 900;
/** The pet's flight from the sky to its seat above the composer. */
export const FLIGHT_MS = 1300;
/** How long the flight waits for the chat's greeting pet before landing over the composer. */
export const FIND_PET_MS = 2000;
/** The flight never starts before this: the chat has a moment to lay out under the sky. */
export const FLIGHT_MIN_WAIT_MS = 350;
/** Past this the chat never came (an error page): the sky just fades and the tour still runs. */
export const FLIGHT_GIVE_UP_MS = 10_000;

// The last chapter falls into place: each area of the workspace arrives as a
// shooting star, one after another, and becomes its star where it lands; then
// its line to the pet draws in. STAR_FALL_S is one star's fall.
export const STAR_FALL_S = 0.7;
export const launchAt = (i: number) => 0.9 + i * 0.38;
export const landAt = (i: number) => launchAt(i) + STAR_FALL_S;
/** How long a star's line to the pet takes to draw, once the star has landed. */
export const LINE_DRAW_S = 0.6;
/** The stars of the last chapter: Omni, your agents & knowledge, automations, plugins, voice. */
export const AREA_COUNT = 5;
/** When the whole constellation is drawn: the last star landed and its line in. */
export const CONSTELLATION_DRAWN_S = landAt(AREA_COUNT - 1) + LINE_DRAW_S;

/**
 * The answers to "What brings you here?". Each lights the stars it leads to
 * ("For you", see AREAS); the examples are what Omni is shown asked. Label and
 * examples are catalogue keys (AuthKey).
 */
export const INTERESTS: (WelcomeInterest & { label: AuthKey; examples: AuthKey[] })[] = [
  {
    id: "code",
    icon: Code2,
    label: "welcome.interests.code.label",
    examples: ["welcome.interests.code.example1", "welcome.interests.code.example2"],
  },
  {
    id: "research",
    icon: Search,
    label: "welcome.interests.research.label",
    examples: ["welcome.interests.research.example1", "welcome.interests.research.example2"],
  },
  {
    id: "writing",
    icon: PenLine,
    label: "welcome.interests.writing.label",
    examples: ["welcome.interests.writing.example1", "welcome.interests.writing.example2"],
  },
  {
    id: "plans",
    icon: MapIcon,
    label: "welcome.interests.plans.label",
    examples: ["welcome.interests.plans.example1", "welcome.interests.plans.example2"],
  },
  {
    id: "data",
    icon: BarChart3,
    label: "welcome.interests.data.label",
    examples: ["welcome.interests.data.example1", "welcome.interests.data.example2"],
  },
  { id: "explore", icon: Compass, label: "welcome.interests.explore.label", examples: [] },
];

/** How the everyday agent is recognised in the catalogue (its name or description). */
const EVERYDAY_KEYWORDS = ["general", "everyday", "assistant", "omni"];

/** What to ask Omni, when no picked interest gave it examples. */
const EVERYDAY_EXAMPLES: AuthKey[] = ["welcome.interests.everyday1", "welcome.interests.writing.example1"];

const matches = (agent: Agent, keywords: string[]) => {
  const text = `${agent.name} ${agent.description}`.toLowerCase();
  return keywords.some((word) => text.includes(word));
};

/** The platform agents Omni is looked for in: active, not the user's own. */
export function platformAgents(agents: Agent[]): Agent[] {
  return agents.filter((agent) => agent.isActive && agent.kind !== "custom");
}

/** The agent for everyday asks: the one the catalogue calls general, else the first. */
export function everydayAgent(agents: Agent[]): Agent | null {
  return agents.find((agent) => matches(agent, EVERYDAY_KEYWORDS)) ?? agents[0] ?? null;
}

/**
 * The four stars around Omni, in the order they land after it. Each names
 * the interests that light it "For you": code leads to building agents and
 * to plugins, research to the knowledge base, plans and data to automations
 * (data also to plugins), "just look around" to voice. Every interest but
 * code also lights Omni (see constellationFor). Icons are the app's own for
 * each area: the sidebar's Agents and Plugins marks and Automations'
 * Workflow, and the composer's voice-mode waveform.
 */
type AreaSpec = Omit<WelcomeArea, "forYou" | "name" | "line" | "lines"> & {
  name: AuthKey;
  line: AuthKey;
  lines: AuthKey[];
  interests: string[];
};

const AREAS: AreaSpec[] = [
  {
    id: "area:agents",
    name: "welcome.areas.agents.name",
    line: "welcome.areas.agents.line",
    icon: AgentsIcon,
    interests: ["code", "research"],
    lines: ["welcome.areas.agents.detail1", "welcome.areas.agents.detail2"],
  },
  {
    id: "area:automations",
    name: "welcome.areas.automations.name",
    line: "welcome.areas.automations.line",
    icon: Workflow,
    interests: ["plans", "data"],
    lines: ["welcome.areas.automations.detail1", "welcome.areas.automations.detail2"],
  },
  {
    id: "area:plugins",
    name: "welcome.areas.plugins.name",
    line: "welcome.areas.plugins.line",
    icon: PluginsIcon,
    interests: ["code", "data"],
    lines: ["welcome.areas.plugins.detail1", "welcome.areas.plugins.detail2"],
  },
  {
    id: "area:voice",
    name: "welcome.areas.voice.name",
    line: "welcome.areas.voice.line",
    icon: PiWaveformBold,
    interests: ["explore"],
    lines: ["welcome.areas.voice.detail1", "welcome.areas.voice.detail2"],
  },
];

/** The code interest: the one that leads past Omni, to building agents and plugins. */
const CODE_INTEREST_ID = "code";

/**
 * The five stars of the last chapter, in the order they land: Omni, then your
 * agents & knowledge, automations, plugins and voice. Omni wears the
 * catalogue's everyday agent's icon (Sparkles while the catalogue loads or has
 * none); it is lit "For you" by every picked interest but code, and shows the
 * first such interest's prompts to try. The others are lit by the interests
 * they list. Words come from `t` (the "auth" namespace), in the language on screen.
 */
export function constellationFor(
  catalogue: Agent[],
  picked: string[],
  t: TFunction<"auth">,
): WelcomeArea[] {
  const everyday = everydayAgent(platformAgents(catalogue));
  const forOmni = INTERESTS.filter((interest) => interest.id !== CODE_INTEREST_ID && picked.includes(interest.id));
  const omni: WelcomeArea = {
    id: "area:omni",
    name: "Omni",
    line: t("welcome.areas.omni.line"),
    icon: everyday?.icon ?? Sparkles,
    forYou: forOmni.length > 0,
    lines: (forOmni.find((interest) => interest.examples.length)?.examples ?? EVERYDAY_EXAMPLES).map(
      (key) => t(key),
    ),
    quoted: true,
  };
  return [
    omni,
    ...AREAS.map(({ interests, name, line, lines, ...area }) => ({
      ...area,
      name: t(name),
      line: t(line),
      lines: lines.map((key) => t(key)),
      forYou: interests.some((id) => picked.includes(id)),
    })),
  ];
}

/** The id of a star's unfolding detail (its button controls it). */
export const detailIdOf = (area: WelcomeArea) => `welcome-detail-${area.id.replace(/[^a-z0-9-]/gi, "-")}`;

/** The name the pet greets with: the first word of the display name, else the username. */
export function firstNameOf(user: UserProfile | null | undefined): string {
  const name = user?.displayName || user?.fullName || user?.username || "";
  return name.trim().split(/\s+/)[0] ?? "";
}
