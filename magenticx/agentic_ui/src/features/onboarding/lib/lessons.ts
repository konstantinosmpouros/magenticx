import type { ComponentType, SVGProps } from "react";
import { Cable, Palette, Shapes, Workflow } from "lucide-react";

import { AgentsIcon } from "@/shared/ui/agents-icon";
import { NewChatIcon } from "@/shared/ui/new-chat-icon";
import { PluginsIcon } from "@/shared/ui/plugins-icon";

import { PROVIDERS_TAB } from "@/shared/lib/consts";
import type { OnboardingLessonId, TourStep } from "@/shared/lib/types";

/**
 * The Get started lessons: one short pet-led tour per part of the app, run on
 * the welcome's tour engine. Each step lights real UI by its `data-tour`
 * value and names the page (`route`), the Settings section (`settings`) or
 * the control to press (`click`) it needs; a step whose target is not on
 * screen (a narrow window hides the agent inspector, a user with every
 * provider set up has no "Connect" button) is skipped, so no lesson strands.
 *
 * How a lesson counts as done:
 * - `data`: from the user's own data, which the app already loads (an active
 *   provider, a conversation, a custom agent, a schedule or workflow, a skill
 *   or MCP server; the Artifacts page visited) — finishing the tour alone
 *   does not tick it, doing the thing does;
 * - `tour`: finishing its tour (nothing to detect).
 */
export type Lesson = {
  id: OnboardingLessonId;
  title: string;
  /** One line under the title in the popover list. */
  about: string;
  /** The app's own icon for the lesson's area (the sidebar's, or Settings' tab's), never a new one. */
  icon: ComponentType<SVGProps<SVGSVGElement>>;
  doneBy: "data" | "tour";
  steps: TourStep[];
};

/** The lessons, in the card's order (the bridge holds the same ids). */
export const LESSONS: Lesson[] = [
  {
    id: "provider",
    title: "Set up a provider",
    about: "Agents run on your own model keys.",
    icon: Cable,
    doneBy: "data",
    steps: [
      {
        id: "provider-profile",
        target: "profile",
        title: "Settings live here",
        body: "Your profile menu opens Settings, where your model providers are.",
        side: "right",
        pet: "speaking",
        radius: 12,
        sidebar: true,
        desktopOnly: true,
      },
      {
        id: "provider-list",
        target: "providers",
        title: "Your model providers",
        body: "OpenAI, Anthropic, Google, xAI — or your own server. Every agent runs on a provider you turn on here.",
        side: "bottom",
        pet: "listening",
        radius: 22,
        settings: PROVIDERS_TAB,
      },
      {
        id: "provider-setup",
        target: "provider-setup",
        first: true,
        title: "Press Connect",
        body: "Paste your key and press Enter: it's tested, stored encrypted, and the provider is turned on for you.",
        side: "left",
        pet: "happy",
        radius: 999,
        padding: 6,
        settings: PROVIDERS_TAB,
        cta: "Got it",
      },
    ],
  },
  {
    id: "chat",
    title: "Chat with an agent",
    about: "Ask, attach files, or just talk.",
    icon: NewChatIcon,
    doneBy: "data",
    steps: [
      {
        id: "chat-composer",
        target: "composer",
        route: "/",
        title: "Ask anything",
        body: "Type here, or drop in files and images. Enter sends; Shift+Enter starts a new line.",
        side: "top",
        pet: "speaking",
        radius: 28,
      },
      {
        id: "chat-agent",
        route: "/",
        target: "agent",
        title: "Pick who answers",
        body: "Each agent has its own tools, skills and memory. Switch any time, even mid-chat.",
        side: "bottom",
        pet: "listening",
        radius: 14,
      },
      {
        id: "chat-approval",
        route: "/",
        target: "approval",
        title: "Decide what needs your OK",
        body: "What waits for your approval, and how hard the agent thinks — one button. Shift+Tab switches approvals.",
        side: "bottom",
        pet: "thinking",
        radius: 12,
      },
      {
        id: "chat-send",
        route: "/",
        target: "voice",
        title: "Send",
        body: "With something typed this button sends it; with the box empty it starts voice mode.",
        side: "top",
        pet: "happy",
        radius: 999,
        cta: "Try it",
      },
    ],
  },
  {
    id: "agent",
    title: "Create your own agent",
    about: "Give it a job, instructions and tools.",
    icon: AgentsIcon,
    doneBy: "data",
    steps: [
      {
        id: "agent-new",
        target: "agents-new",
        first: true,
        route: "/agents",
        title: "New agent",
        body: "Your agents live on the Agents page. Start one from here.",
        side: "bottom",
        pet: "speaking",
        radius: 12,
      },
      {
        id: "agent-start",
        target: "agent-start-blank",
        route: "/agents/new",
        title: "Start blank, or from a template",
        body: "Build on the canvas, pick a ready-made template, or import a YAML file.",
        side: "bottom",
        pet: "thinking",
        radius: 18,
      },
      {
        id: "agent-name",
        target: "agent-name",
        route: "/agents/new?via=canvas",
        title: "Name it",
        body: "A short name you'll recognise in the agent picker.",
        side: "bottom",
        pet: "listening",
        radius: 10,
      },
      {
        id: "agent-model",
        target: "agent-model",
        route: "/agents/new?via=canvas&section=identity",
        title: "Choose its model",
        body: "Any model from the providers you've turned on.",
        side: "left",
        pet: "thinking",
        radius: 12,
      },
      {
        id: "agent-instructions",
        target: "agent-instructions",
        route: "/agents/new?via=canvas&section=instructions",
        title: "Tell it how to work",
        body: "Its instructions: the job, the tone, what to check before answering.",
        side: "left",
        pet: "speaking",
        radius: 12,
      },
      {
        id: "agent-tools",
        target: "agent-tools",
        route: "/agents/new?via=canvas&section=tools",
        title: "Give it tools",
        body: "Web search, files, your MCP servers — and which of them must ask you first.",
        side: "left",
        pet: "happy",
        radius: 12,
      },
      {
        id: "agent-save",
        route: "/agents/new?via=canvas&section=tools",
        target: "agent-save",
        title: "Create it",
        body: "Save, and it's in your agent picker. Every save is kept, so you can go back.",
        side: "bottom",
        pet: "happy",
        radius: 12,
        cta: "Got it",
      },
    ],
  },
  {
    id: "automation",
    title: "Build an automation",
    about: "Run an agent on a schedule, or chain steps.",
    icon: Workflow,
    doneBy: "data",
    steps: [
      {
        id: "automation-kinds",
        target: "automations-area",
        route: "/automations",
        title: "Two kinds of automation",
        body: "A schedule runs one agent on a timer. A workflow chains steps: agents, approvals, branches.",
        side: "bottom",
        pet: "speaking",
        radius: 14,
      },
      {
        id: "automation-new",
        route: "/automations",
        target: "automations-new",
        first: true,
        title: "New schedule",
        body: "Let's start with a schedule.",
        side: "bottom",
        pet: "listening",
        radius: 12,
      },
      {
        id: "automation-agent",
        route: "/automations",
        target: "schedule-agent",
        click: "automations-new",
        title: "Who does the work",
        body: "Pick the agent that runs each time.",
        side: "right",
        pet: "thinking",
        radius: 10,
      },
      {
        id: "automation-prompt",
        route: "/automations",
        target: "schedule-prompt",
        title: "What to do",
        body: "Write the instruction as you would in a chat — \"Sum up yesterday's AI news\".",
        side: "right",
        pet: "speaking",
        radius: 10,
      },
      {
        id: "automation-timing",
        route: "/automations",
        target: "schedule-timing",
        title: "When to run",
        body: "Once, every day or week, or a custom rule. It runs in your time zone.",
        side: "right",
        pet: "listening",
        radius: 12,
      },
      {
        id: "automation-save",
        route: "/automations",
        target: "schedule-save",
        title: "Create it",
        body: "Its runs land as conversations you can open, with the results waiting.",
        side: "top",
        pet: "happy",
        radius: 12,
      },
      {
        id: "automation-workflow",
        target: "workflow-trigger",
        route: "/workflows/new?blank=1",
        title: "Or build a workflow",
        body: "Start with a trigger — a schedule or a manual run — then add steps after it.",
        side: "bottom",
        pet: "thinking",
        radius: 16,
      },
      {
        id: "automation-steps",
        route: "/workflows/new?blank=1",
        target: "workflow-palette",
        first: true,
        title: "Add steps",
        body: "Agents, approvals, conditions and more: Add step lists them all. Click one, or drag it onto the canvas.",
        side: "bottom",
        pet: "speaking",
        radius: 12,
      },
      {
        id: "automation-workflow-save",
        route: "/workflows/new?blank=1",
        target: "workflow-save",
        title: "Publish it",
        body: "Your edits save themselves as a draft. Publish makes it live: Run and its trigger use the published version.",
        side: "bottom",
        pet: "happy",
        radius: 12,
        cta: "Got it",
      },
    ],
  },
  {
    id: "plugin",
    title: "Add a plugin",
    about: "Skills and MCP servers for your agents.",
    icon: PluginsIcon,
    doneBy: "data",
    steps: [
      {
        id: "plugin-tabs",
        target: "plugins-tabs",
        route: "/plugins",
        title: "Browse and Installed",
        body: "Browse finds skills and MCP servers; Installed holds what you added.",
        side: "bottom",
        pet: "speaking",
        radius: 14,
      },
      {
        id: "plugin-search",
        route: "/plugins",
        target: "plugins-search",
        title: "Find one",
        body: "One search for both. Open an MCP server to see its tools before you add it.",
        side: "bottom",
        pet: "listening",
        radius: 12,
      },
      {
        id: "plugin-new",
        target: "plugins-new",
        route: "/plugins",
        title: "Add your own",
        body: "New makes a skill, or adds an MCP server by its URL. Keys stay encrypted on our side.",
        side: "bottom",
        pet: "happy",
        radius: 12,
        cta: "Got it",
      },
    ],
  },
  {
    id: "files",
    title: "Find your files",
    about: "Everything your agents made, in one place.",
    icon: Shapes,
    doneBy: "data",
    steps: [
      {
        id: "files-list",
        target: "artifacts-list",
        route: "/artifacts",
        title: "Your artifacts",
        body: "Every file your agents wrote, from every chat. Open one to preview it.",
        side: "top",
        pet: "speaking",
        radius: 16,
      },
      {
        id: "files-filter",
        route: "/artifacts",
        target: "artifacts-filter",
        title: "Find one fast",
        body: "Search by name, or filter by type and where it came from.",
        side: "bottom",
        pet: "happy",
        radius: 14,
        cta: "Got it",
      },
    ],
  },
  {
    id: "personalize",
    title: "Make it yours",
    about: "Themes, personality and memory.",
    icon: Palette,
    doneBy: "tour",
    steps: [
      {
        id: "personalize-theme",
        target: "settings-theme",
        title: "Pick a theme",
        body: "Six looks, light and dark. It changes the whole app at once.",
        side: "bottom",
        pet: "happy",
        radius: 16,
        settings: "general",
      },
      {
        id: "personalize-personality",
        target: "settings-personality",
        title: "Choose a personality",
        body: "How agents talk to you: friendly, efficient, candid, and more.",
        side: "bottom",
        pet: "speaking",
        radius: 12,
        settings: "personalization",
      },
      {
        id: "personalize-instructions",
        target: "settings-instructions",
        title: "Tell them about you",
        body: "Custom instructions every agent reads: what you do and how you like answers.",
        side: "bottom",
        pet: "listening",
        radius: 12,
        settings: "personalization",
      },
      {
        id: "personalize-memory",
        target: "settings-memory",
        title: "Memory",
        body: "Agents remember what matters across chats. Turn it off any time.",
        side: "top",
        pet: "thinking",
        radius: 12,
        settings: "personalization",
        cta: "Done",
      },
    ],
  },
];

/** A lesson by its id. */
export const lessonById = (id: OnboardingLessonId): Lesson | undefined => LESSONS.find((lesson) => lesson.id === id);

/** A lesson's steps for this screen: the rail's steps only where the rail is on screen. */
export const lessonStepsFor = (lesson: Lesson, phone: boolean): TourStep[] =>
  lesson.steps.filter((step) => (phone ? !step.desktopOnly : !step.phoneOnly));
