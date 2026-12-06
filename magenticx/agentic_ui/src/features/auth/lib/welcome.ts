import { BarChart3, Code2, Compass, Map as MapIcon, PenLine, Search, Sparkles, Workflow } from "lucide-react";
import { PiWaveformBold } from "react-icons/pi";

import type { Agent, UserProfile, WelcomeArea, WelcomeInterest, WelcomeScene } from "@/shared/lib/types";
import { AgentsIcon } from "@/shared/ui/agents-icon";
import { PluginsIcon } from "@/shared/ui/plugins-icon";

/**
 * The welcome story's words and its last chapter's constellation (plan 49, decision
 * 7: English only, in one module). The story itself is
 * features/auth/components/welcome.
 */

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
 * ("For you", see AREAS); the examples are what Omni is shown asked.
 */
export const INTERESTS: WelcomeInterest[] = [
  {
    id: "code",
    icon: Code2,
    label: "Write and review code",
    examples: ["Review my last pull request", "Find the bug in this function"],
  },
  {
    id: "research",
    icon: Search,
    label: "Research a topic",
    examples: ["What's new in RAG this month?", "Compare three vector databases"],
  },
  {
    id: "writing",
    icon: PenLine,
    label: "Write and translate",
    examples: ["Draft a reply to this email", "Translate this page into Greek"],
  },
  {
    id: "plans",
    icon: MapIcon,
    label: "Plan trips and events",
    examples: ["Plan three relaxed days in Chania", "Find a quiet beach near Athens"],
  },
  {
    id: "data",
    icon: BarChart3,
    label: "Work with data",
    examples: ["Chart last quarter's sales", "Clean up this spreadsheet"],
  },
  { id: "explore", icon: Compass, label: "Just look around", examples: [] },
];

/** How the everyday agent is recognised in the catalogue (its name or description). */
const EVERYDAY_KEYWORDS = ["general", "everyday", "assistant", "omni"];

/** What to ask Omni, when no picked interest gave it examples. */
const EVERYDAY_EXAMPLES = ["Summarise this PDF for me", "Draft a reply to this email"];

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
const AREAS: (Omit<WelcomeArea, "forYou"> & { interests: string[] })[] = [
  {
    id: "area:agents",
    name: "Your agents & knowledge",
    line: "Build agents, give them your knowledge base",
    icon: AgentsIcon,
    interests: ["code", "research"],
    lines: ["Build an agent with its own job, model and tools", "Give it your documents to answer from"],
  },
  {
    id: "area:automations",
    name: "Automations",
    line: "Scheduled tasks and workflows that run for you",
    icon: Workflow,
    interests: ["plans", "data"],
    lines: ["Run a prompt every morning, or on any schedule", "Chain agents into a workflow"],
  },
  {
    id: "area:plugins",
    name: "Plugins",
    line: "Skills and MCP servers your agents can use",
    icon: PluginsIcon,
    interests: ["code", "data"],
    lines: ["Teach your agents new skills", "Connect MCP servers and use their tools"],
  },
  {
    id: "area:voice",
    name: "Voice",
    line: "Talk to your agents instead of typing",
    icon: PiWaveformBold,
    interests: ["explore"],
    lines: ["Have a live voice conversation", "Dictate a message instead of typing it"],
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
 * they list.
 */
export function constellationFor(catalogue: Agent[], picked: string[]): WelcomeArea[] {
  const everyday = everydayAgent(platformAgents(catalogue));
  const forOmni = INTERESTS.filter((interest) => interest.id !== CODE_INTEREST_ID && picked.includes(interest.id));
  const omni: WelcomeArea = {
    id: "area:omni",
    name: "Omni",
    line: "Your everyday assistant",
    icon: everyday?.icon ?? Sparkles,
    forYou: forOmni.length > 0,
    lines: forOmni.find((interest) => interest.examples.length)?.examples ?? EVERYDAY_EXAMPLES,
    quoted: true,
  };
  return [
    omni,
    ...AREAS.map(({ interests, ...area }) => ({ ...area, forYou: interests.some((id) => picked.includes(id)) })),
  ];
}

/** The id of a star's unfolding detail (its button controls it). */
export const detailIdOf = (area: WelcomeArea) => `welcome-detail-${area.id.replace(/[^a-z0-9-]/gi, "-")}`;

/** The name the pet greets with: the first word of the display name, else the username. */
export function firstNameOf(user: UserProfile | null | undefined): string {
  const name = user?.displayName || user?.fullName || user?.username || "";
  return name.trim().split(/\s+/)[0] ?? "";
}
