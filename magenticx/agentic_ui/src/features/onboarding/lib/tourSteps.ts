import { FolderOpen, Puzzle, Search, Workflow } from "lucide-react";

import { PROVIDERS_TAB } from "@/shared/lib/consts";
import type { TourStep } from "@/shared/lib/types";

/**
 * The pet-led tour's steps, in order (plan 49, Phase D; English only,
 * decision 7). Each lights the element(s) carrying its `data-tour` value; a
 * step whose target is not on screen is skipped (TourLayer), so a missing
 * button never strands the tour.
 */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "composer",
    target: "composer",
    title: "Ask me anything",
    body: "Type here, or drop in files and images. Enter sends; Shift+Enter starts a new line.",
    side: "top",
    pet: "speaking",
    radius: 28,
    sidebar: false,
  },
  {
    id: "agent",
    target: "agent",
    title: "Pick who answers",
    body: "Each agent has its own tools, skills and memory. Switch any time, even mid-chat.",
    side: "bottom",
    pet: "listening",
    radius: 14,
    sidebar: false,
  },
  {
    id: "approval",
    target: "approval",
    title: "You stay in charge",
    body: "Choose what an agent may do on its own. Anything that changes things can wait for your OK.",
    side: "bottom",
    pet: "thinking",
    radius: 12,
  },
  {
    id: "voice",
    target: "voice",
    title: "Or just talk",
    body: "Voice mode lets you speak with me — I listen and answer out loud.",
    side: "bottom",
    pet: "speaking",
    radius: 16,
  },
  {
    id: "private",
    target: "private",
    title: "Private chats",
    body: "Nothing goes to your history or memory. I even put on a disguise for these.",
    side: "left",
    pet: "surprised",
    radius: 999,
    sidebar: false,
  },
  {
    id: "history",
    target: "history",
    // The chat list as drawn: its section labels and rows, not the empty space below them.
    within: "[data-sidebar=group-label], [data-sidebar=menu-button]",
    title: "Your chats",
    body: "Everything you've talked about lives here. Pin the ones you come back to.",
    side: "right",
    pet: "happy",
    padding: 6,
    radius: 14,
    sidebar: true,
    desktopOnly: true,
  },
  {
    id: "workspace",
    target: "workspace",
    title: "Your workspace",
    body: [
      { icon: Search, name: "Search", what: "every chat you've had" },
      { icon: FolderOpen, name: "Artifacts", what: "every file your agents made" },
      { icon: Puzzle, name: "Plugins", what: "skills and your own MCP servers" },
      { icon: Workflow, name: "Automations", what: "scheduled runs and workflows" },
    ],
    side: "right",
    pet: "thinking",
    radius: 12,
    sidebar: true,
    desktopOnly: true,
  },
  {
    id: "agents",
    target: "agents",
    title: "Build your own agents",
    body: "Give an agent a job, tools and instructions — and soon a pet of its own, designed by you.",
    side: "right",
    pet: "happy",
    radius: 10,
    sidebar: true,
    desktopOnly: true,
  },
  {
    id: "menu",
    target: "menu",
    title: "Everything else is in here",
    body: "Your chats, search, files, plugins, automations, agents and settings.",
    side: "bottom",
    pet: "happy",
    radius: 999,
    phoneOnly: true,
  },
  {
    id: "profile",
    target: "profile",
    title: "Make it yours",
    body: "Settings, memory, usage and themes.",
    side: "right",
    pet: "happy",
    radius: 12,
    sidebar: true,
    desktopOnly: true,
  },
  {
    // A bit inside: Settings opens on Providers, since no agent runs before a
    // provider is on. Left out once one is (TourLayer); last, so leaving it
    // out never moves the steps before it.
    id: "providers",
    target: "providers",
    title: "Add your model provider",
    body: "Agents run on your own keys. Add your OpenAI key (or Anthropic, Google, xAI) — it's tested and turned on for you.",
    side: "bottom",
    pet: "listening",
    radius: 22,
    sidebar: false,
    settings: PROVIDERS_TAB,
    needsProvider: true,
    cta: "Got it",
  },
];

/**
 * The steps for this screen: the rail's steps on a desktop, the menu's on a
 * phone; the provider step only while the user has no active provider.
 */
export function stepsFor(phone: boolean, hasProvider = false): TourStep[] {
  return TOUR_STEPS.filter(
    (step) => (phone ? !step.desktopOnly : !step.phoneOnly) && !(step.needsProvider && hasProvider),
  );
}

/** The line the pet leaves with, once the last step is done. */
export const goodbyeLine = (firstName: string) =>
  firstName ? `You're all set, ${firstName}. Say hi!` : "You're all set. Say hi!";
