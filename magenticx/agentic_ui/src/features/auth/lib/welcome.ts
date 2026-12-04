import { BarChart3, Code2, Compass, Map as MapIcon, PenLine, Plus, Search } from "lucide-react";

import type {
  Agent,
  UserProfile,
  WelcomeInterest,
  WelcomeScene,
  WelcomeTeamMember,
} from "@/shared/lib/types";

/**
 * The welcome story's words and its team logic (plan 49, decision 7: English
 * only, in one module). The story itself is features/auth/components/welcome.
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

// The team falls into place: each agent arrives as a shooting star, one after
// another, and becomes its star where it lands. STAR_FALL_S is one star's fall.
export const STAR_FALL_S = 0.7;
export const launchAt = (i: number) => 0.9 + i * 0.4;
export const landAt = (i: number) => launchAt(i) + STAR_FALL_S;

/** At most this many agents in the constellation (the hub has five spots, one is your own). */
export const TEAM_SIZE = 4;

/**
 * The answers to "What brings you here?". Each finds its agents by keywords in
 * the catalogue's name and description, never by agent id (agents are renamed
 * and added without a UI release). An interest with no keywords, or one that
 * matches nothing, points at the everyday agent.
 */
export const INTERESTS: WelcomeInterest[] = [
  {
    id: "code",
    icon: Code2,
    label: "Write and review code",
    keywords: ["code", "review", "program", "develop", "software", "debug"],
    examples: ["Review my last pull request", "Find the bug in this function"],
  },
  {
    id: "research",
    icon: Search,
    label: "Research a topic",
    keywords: ["research", "sources", "papers", "analyst", "brief"],
    examples: ["What's new in RAG this month?", "Compare three vector databases"],
  },
  {
    id: "writing",
    icon: PenLine,
    label: "Write and translate",
    keywords: ["writ", "translat", "draft", "edit"],
    examples: ["Draft a reply to this email", "Translate this page into Greek"],
  },
  {
    id: "plans",
    icon: MapIcon,
    label: "Plan trips and events",
    keywords: ["trip", "travel", "plan", "event", "itinerar"],
    examples: ["Plan three relaxed days in Chania", "Find a quiet beach near Athens"],
  },
  {
    id: "data",
    icon: BarChart3,
    label: "Work with data",
    keywords: ["data", "sql", "excel", "spreadsheet", "chart", "analy"],
    examples: ["Chart last quarter's sales", "Clean up this spreadsheet"],
  },
  { id: "explore", icon: Compass, label: "Just look around", keywords: [], examples: [] },
];

/** How the everyday agent is recognised in the catalogue (its name or description). */
const EVERYDAY_KEYWORDS = ["general", "everyday", "assistant", "omni"];

/** What to ask the everyday agent, when no interest gave it examples. */
const EVERYDAY_EXAMPLES = ["Summarise this PDF for me", "Draft a reply to this email"];

/** The empty star at the end: the agent the user may build. */
const OWN_AGENT: WelcomeTeamMember = {
  id: "own",
  name: "Your own agent",
  description: "Give it a job and the tools for it",
  icon: Plus,
  forYou: false,
  own: true,
  examples: ["Build one in Agents, whenever you like"],
};

const textOf = (agent: Agent) => `${agent.name} ${agent.description}`.toLowerCase();

const matches = (agent: Agent, keywords: string[]) => {
  const text = textOf(agent);
  return keywords.some((word) => text.includes(word));
};

/** The platform agents the team is drawn from: active, not the user's own. */
export function platformAgents(agents: Agent[]): Agent[] {
  return agents.filter((agent) => agent.isActive && agent.kind !== "custom");
}

/** The agent for everyday asks: the one the catalogue calls general, else the first. */
export function everydayAgent(agents: Agent[]): Agent | null {
  return agents.find((agent) => matches(agent, EVERYDAY_KEYWORDS)) ?? agents[0] ?? null;
}

/**
 * The team in the order it lights up: the agents the picked interests point
 * at first ("For you"), then the rest, at most TEAM_SIZE, and your own
 * (empty) star last.
 */
export function teamFor(catalogue: Agent[], picked: string[]): WelcomeTeamMember[] {
  const agents = platformAgents(catalogue);
  const everyday = everydayAgent(agents);
  const chosen = INTERESTS.filter((interest) => picked.includes(interest.id));
  const interestsOf = (agent: Agent, among: WelcomeInterest[]) =>
    among.filter((interest) =>
      interest.keywords.length
        ? matches(agent, interest.keywords) ||
          // An interest no agent answers falls back to the everyday one.
          (agent === everyday && !agents.some((a) => matches(a, interest.keywords)))
        : agent === everyday,
    );
  const members = agents.map((agent) => {
    const mine = interestsOf(agent, chosen);
    const any = interestsOf(agent, INTERESTS);
    const examples = [...mine, ...any].find((interest) => interest.examples.length)?.examples;
    return {
      id: agent.id,
      name: agent.name,
      description: agent.description,
      icon: agent.icon,
      forYou: mine.length > 0,
      examples: examples ?? (agent === everyday ? EVERYDAY_EXAMPLES : [agent.description]),
    };
  });
  // Stable: "For you" first, the catalogue's order otherwise.
  const ordered = [...members.filter((m) => m.forYou), ...members.filter((m) => !m.forYou)];
  return [...ordered.slice(0, TEAM_SIZE), OWN_AGENT];
}

/** The team chapter's line under the title, naming the everyday agent when there is one. */
export function teamLine(catalogue: Agent[]): string {
  const everyday = everydayAgent(platformAgents(catalogue));
  const lead = everyday ? `${everyday.name} takes everyday asks.` : "Your agents take everyday asks.";
  return `${lead} Specialists step in when you need them, and you can build your own.`;
}

/** The name the pet greets with: the first word of the display name, else the username. */
export function firstNameOf(user: UserProfile | null | undefined): string {
  const name = user?.displayName || user?.fullName || user?.username || "";
  return name.trim().split(/\s+/)[0] ?? "";
}
