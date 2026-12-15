import type { ComponentType, SVGProps } from "react";
import { Cable, Palette, Shapes, Workflow } from "lucide-react";

import { AgentsIcon } from "@/shared/ui/agents-icon";
import { NewChatIcon } from "@/shared/ui/new-chat-icon";
import { PluginsIcon } from "@/shared/ui/plugins-icon";

import { PROVIDERS_TAB } from "@/shared/lib/consts";
import type { OnboardingLessonId, TourStep } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";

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
    get title() {
      return i18n.t("onboarding:lessons.provider.title");
    },
    get about() {
      return i18n.t("onboarding:lessons.provider.about");
    },
    icon: Cable,
    doneBy: "data",
    steps: [
      {
        id: "provider-profile",
        target: "profile",
        get title() {
          return i18n.t("onboarding:lessons.provider.steps.provider-profile.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.provider.steps.provider-profile.body");
        },
        side: "right",
        pet: "speaking",
        radius: 12,
        sidebar: true,
        desktopOnly: true,
      },
      {
        id: "provider-list",
        target: "providers",
        get title() {
          return i18n.t("onboarding:lessons.provider.steps.provider-list.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.provider.steps.provider-list.body");
        },
        side: "bottom",
        pet: "listening",
        radius: 22,
        settings: PROVIDERS_TAB,
      },
      {
        id: "provider-setup",
        target: "provider-setup",
        first: true,
        get title() {
          return i18n.t("onboarding:lessons.provider.steps.provider-setup.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.provider.steps.provider-setup.body");
        },
        side: "left",
        pet: "happy",
        radius: 999,
        padding: 6,
        settings: PROVIDERS_TAB,
        get cta() {
          return i18n.t("onboarding:cta.gotIt");
        },
      },
    ],
  },
  {
    id: "chat",
    get title() {
      return i18n.t("onboarding:lessons.chat.title");
    },
    get about() {
      return i18n.t("onboarding:lessons.chat.about");
    },
    icon: NewChatIcon,
    doneBy: "data",
    steps: [
      {
        id: "chat-composer",
        target: "composer",
        route: "/",
        get title() {
          return i18n.t("onboarding:lessons.chat.steps.chat-composer.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.chat.steps.chat-composer.body");
        },
        side: "top",
        pet: "speaking",
        radius: 28,
      },
      {
        id: "chat-agent",
        route: "/",
        target: "agent",
        get title() {
          return i18n.t("onboarding:lessons.chat.steps.chat-agent.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.chat.steps.chat-agent.body");
        },
        side: "bottom",
        pet: "listening",
        radius: 14,
      },
      {
        id: "chat-approval",
        route: "/",
        target: "approval",
        get title() {
          return i18n.t("onboarding:lessons.chat.steps.chat-approval.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.chat.steps.chat-approval.body");
        },
        side: "bottom",
        pet: "thinking",
        radius: 12,
      },
      {
        id: "chat-send",
        route: "/",
        target: "voice",
        get title() {
          return i18n.t("onboarding:lessons.chat.steps.chat-send.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.chat.steps.chat-send.body");
        },
        side: "top",
        pet: "happy",
        radius: 999,
        get cta() {
          return i18n.t("onboarding:cta.tryIt");
        },
      },
    ],
  },
  {
    id: "agent",
    get title() {
      return i18n.t("onboarding:lessons.agent.title");
    },
    get about() {
      return i18n.t("onboarding:lessons.agent.about");
    },
    icon: AgentsIcon,
    doneBy: "data",
    steps: [
      {
        id: "agent-new",
        target: "agents-new",
        first: true,
        route: "/agents",
        get title() {
          return i18n.t("onboarding:lessons.agent.steps.agent-new.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.agent.steps.agent-new.body");
        },
        side: "bottom",
        pet: "speaking",
        radius: 12,
      },
      {
        id: "agent-start",
        target: "agent-start-blank",
        route: "/agents/new",
        get title() {
          return i18n.t("onboarding:lessons.agent.steps.agent-start.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.agent.steps.agent-start.body");
        },
        side: "bottom",
        pet: "thinking",
        radius: 18,
      },
      {
        id: "agent-name",
        target: "agent-name",
        route: "/agents/new?via=canvas",
        get title() {
          return i18n.t("onboarding:lessons.agent.steps.agent-name.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.agent.steps.agent-name.body");
        },
        side: "bottom",
        pet: "listening",
        radius: 10,
      },
      {
        id: "agent-model",
        target: "agent-model",
        route: "/agents/new?via=canvas&section=identity",
        get title() {
          return i18n.t("onboarding:lessons.agent.steps.agent-model.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.agent.steps.agent-model.body");
        },
        side: "left",
        pet: "thinking",
        radius: 12,
      },
      {
        id: "agent-instructions",
        target: "agent-instructions",
        route: "/agents/new?via=canvas&section=instructions",
        get title() {
          return i18n.t("onboarding:lessons.agent.steps.agent-instructions.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.agent.steps.agent-instructions.body");
        },
        side: "left",
        pet: "speaking",
        radius: 12,
      },
      {
        id: "agent-tools",
        target: "agent-tools",
        route: "/agents/new?via=canvas&section=tools",
        get title() {
          return i18n.t("onboarding:lessons.agent.steps.agent-tools.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.agent.steps.agent-tools.body");
        },
        side: "left",
        pet: "happy",
        radius: 12,
      },
      {
        id: "agent-save",
        route: "/agents/new?via=canvas&section=tools",
        target: "agent-save",
        get title() {
          return i18n.t("onboarding:lessons.agent.steps.agent-save.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.agent.steps.agent-save.body");
        },
        side: "bottom",
        pet: "happy",
        radius: 12,
        get cta() {
          return i18n.t("onboarding:cta.gotIt");
        },
      },
    ],
  },
  {
    id: "automation",
    get title() {
      return i18n.t("onboarding:lessons.automation.title");
    },
    get about() {
      return i18n.t("onboarding:lessons.automation.about");
    },
    icon: Workflow,
    doneBy: "data",
    steps: [
      {
        id: "automation-kinds",
        target: "automations-area",
        route: "/automations",
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-kinds.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-kinds.body");
        },
        side: "bottom",
        pet: "speaking",
        radius: 14,
      },
      {
        id: "automation-new",
        route: "/automations",
        target: "automations-new",
        first: true,
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-new.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-new.body");
        },
        side: "bottom",
        pet: "listening",
        radius: 12,
      },
      {
        id: "automation-agent",
        route: "/automations",
        target: "schedule-agent",
        click: "automations-new",
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-agent.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-agent.body");
        },
        side: "right",
        pet: "thinking",
        radius: 10,
      },
      {
        id: "automation-prompt",
        route: "/automations",
        target: "schedule-prompt",
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-prompt.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-prompt.body");
        },
        side: "right",
        pet: "speaking",
        radius: 10,
      },
      {
        id: "automation-timing",
        route: "/automations",
        target: "schedule-timing",
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-timing.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-timing.body");
        },
        side: "right",
        pet: "listening",
        radius: 12,
      },
      {
        id: "automation-save",
        route: "/automations",
        target: "schedule-save",
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-save.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-save.body");
        },
        side: "top",
        pet: "happy",
        radius: 12,
      },
      {
        id: "automation-workflow",
        target: "workflow-trigger",
        route: "/workflows/new?blank=1",
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-workflow.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-workflow.body");
        },
        side: "bottom",
        pet: "thinking",
        radius: 16,
      },
      {
        id: "automation-steps",
        route: "/workflows/new?blank=1",
        target: "workflow-palette",
        first: true,
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-steps.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-steps.body");
        },
        side: "bottom",
        pet: "speaking",
        radius: 12,
      },
      {
        id: "automation-workflow-save",
        route: "/workflows/new?blank=1",
        target: "workflow-save",
        get title() {
          return i18n.t("onboarding:lessons.automation.steps.automation-workflow-save.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.automation.steps.automation-workflow-save.body");
        },
        side: "bottom",
        pet: "happy",
        radius: 12,
        get cta() {
          return i18n.t("onboarding:cta.gotIt");
        },
      },
    ],
  },
  {
    id: "plugin",
    get title() {
      return i18n.t("onboarding:lessons.plugin.title");
    },
    get about() {
      return i18n.t("onboarding:lessons.plugin.about");
    },
    icon: PluginsIcon,
    doneBy: "data",
    steps: [
      {
        id: "plugin-tabs",
        target: "plugins-tabs",
        route: "/plugins",
        get title() {
          return i18n.t("onboarding:lessons.plugin.steps.plugin-tabs.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.plugin.steps.plugin-tabs.body");
        },
        side: "bottom",
        pet: "speaking",
        radius: 14,
      },
      {
        id: "plugin-search",
        route: "/plugins",
        target: "plugins-search",
        get title() {
          return i18n.t("onboarding:lessons.plugin.steps.plugin-search.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.plugin.steps.plugin-search.body");
        },
        side: "bottom",
        pet: "listening",
        radius: 12,
      },
      {
        id: "plugin-new",
        target: "plugins-new",
        route: "/plugins",
        get title() {
          return i18n.t("onboarding:lessons.plugin.steps.plugin-new.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.plugin.steps.plugin-new.body");
        },
        side: "bottom",
        pet: "happy",
        radius: 12,
        get cta() {
          return i18n.t("onboarding:cta.gotIt");
        },
      },
    ],
  },
  {
    id: "files",
    get title() {
      return i18n.t("onboarding:lessons.files.title");
    },
    get about() {
      return i18n.t("onboarding:lessons.files.about");
    },
    icon: Shapes,
    doneBy: "data",
    steps: [
      {
        id: "files-list",
        target: "artifacts-list",
        route: "/artifacts",
        get title() {
          return i18n.t("onboarding:lessons.files.steps.files-list.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.files.steps.files-list.body");
        },
        side: "top",
        pet: "speaking",
        radius: 16,
      },
      {
        id: "files-filter",
        route: "/artifacts",
        target: "artifacts-filter",
        get title() {
          return i18n.t("onboarding:lessons.files.steps.files-filter.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.files.steps.files-filter.body");
        },
        side: "bottom",
        pet: "happy",
        radius: 14,
        get cta() {
          return i18n.t("onboarding:cta.gotIt");
        },
      },
    ],
  },
  {
    id: "personalize",
    get title() {
      return i18n.t("onboarding:lessons.personalize.title");
    },
    get about() {
      return i18n.t("onboarding:lessons.personalize.about");
    },
    icon: Palette,
    doneBy: "tour",
    steps: [
      {
        id: "personalize-theme",
        target: "settings-theme",
        get title() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-theme.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-theme.body");
        },
        side: "bottom",
        pet: "happy",
        radius: 16,
        settings: "general",
      },
      {
        id: "personalize-personality",
        target: "settings-personality",
        get title() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-personality.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-personality.body");
        },
        side: "bottom",
        pet: "speaking",
        radius: 12,
        settings: "personalization",
      },
      {
        id: "personalize-instructions",
        target: "settings-instructions",
        get title() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-instructions.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-instructions.body");
        },
        side: "bottom",
        pet: "listening",
        radius: 12,
        settings: "personalization",
      },
      {
        id: "personalize-memory",
        target: "settings-memory",
        get title() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-memory.title");
        },
        get body() {
          return i18n.t("onboarding:lessons.personalize.steps.personalize-memory.body");
        },
        side: "top",
        pet: "thinking",
        radius: 12,
        settings: "personalization",
        get cta() {
          return i18n.t("onboarding:cta.done");
        },
      },
    ],
  },
];

/** A lesson by its id. */
export const lessonById = (id: OnboardingLessonId): Lesson | undefined => LESSONS.find((lesson) => lesson.id === id);

/** A lesson's steps for this screen: the rail's steps only where the rail is on screen. */
export const lessonStepsFor = (lesson: Lesson, phone: boolean): TourStep[] =>
  lesson.steps.filter((step) => (phone ? !step.desktopOnly : !step.phoneOnly));
