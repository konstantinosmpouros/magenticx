import { FolderOpen, Puzzle, Search, Workflow } from "lucide-react";

import { PROVIDERS_TAB } from "@/shared/lib/consts";
import type { TourStep } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";

/**
 * The pet-led tour's steps, in order (plan 49, Phase D). Their words come
 * from the `onboarding` catalogue at render (plan 54). Each lights the element(s) carrying its `data-tour` value; a
 * step whose target is not on screen is skipped (TourLayer), so a missing
 * button never strands the tour.
 */
export const TOUR_STEPS: TourStep[] = [
  {
    id: "composer",
    target: "composer",
    get title() {
      return i18n.t("onboarding:tour.composer.title");
    },
    get body() {
      return i18n.t("onboarding:tour.composer.body");
    },
    side: "top",
    pet: "speaking",
    radius: 28,
    sidebar: false,
  },
  {
    id: "agent",
    target: "agent",
    get title() {
      return i18n.t("onboarding:tour.agent.title");
    },
    get body() {
      return i18n.t("onboarding:tour.agent.body");
    },
    side: "bottom",
    pet: "listening",
    radius: 14,
    sidebar: false,
  },
  {
    id: "approval",
    target: "approval",
    get title() {
      return i18n.t("onboarding:tour.approval.title");
    },
    get body() {
      return i18n.t("onboarding:tour.approval.body");
    },
    side: "bottom",
    pet: "thinking",
    radius: 12,
  },
  {
    id: "voice",
    target: "voice",
    get title() {
      return i18n.t("onboarding:tour.voice.title");
    },
    get body() {
      return i18n.t("onboarding:tour.voice.body");
    },
    side: "bottom",
    pet: "speaking",
    radius: 16,
  },
  {
    id: "private",
    target: "private",
    get title() {
      return i18n.t("onboarding:tour.private.title");
    },
    get body() {
      return i18n.t("onboarding:tour.private.body");
    },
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
    get title() {
      return i18n.t("onboarding:tour.history.title");
    },
    get body() {
      return i18n.t("onboarding:tour.history.body");
    },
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
    get title() {
      return i18n.t("onboarding:tour.workspace.title");
    },
    body: [
      {
        icon: Search,
        get name() {
          return i18n.t("onboarding:tour.workspaceRows.search.name");
        },
        get what() {
          return i18n.t("onboarding:tour.workspaceRows.search.what");
        },
      },
      {
        icon: FolderOpen,
        get name() {
          return i18n.t("onboarding:tour.workspaceRows.artifacts.name");
        },
        get what() {
          return i18n.t("onboarding:tour.workspaceRows.artifacts.what");
        },
      },
      {
        icon: Puzzle,
        get name() {
          return i18n.t("onboarding:tour.workspaceRows.plugins.name");
        },
        get what() {
          return i18n.t("onboarding:tour.workspaceRows.plugins.what");
        },
      },
      {
        icon: Workflow,
        get name() {
          return i18n.t("onboarding:tour.workspaceRows.automations.name");
        },
        get what() {
          return i18n.t("onboarding:tour.workspaceRows.automations.what");
        },
      },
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
    get title() {
      return i18n.t("onboarding:tour.agents.title");
    },
    get body() {
      return i18n.t("onboarding:tour.agents.body");
    },
    side: "right",
    pet: "happy",
    radius: 10,
    sidebar: true,
    desktopOnly: true,
  },
  {
    id: "menu",
    target: "menu",
    get title() {
      return i18n.t("onboarding:tour.menu.title");
    },
    get body() {
      return i18n.t("onboarding:tour.menu.body");
    },
    side: "bottom",
    pet: "happy",
    radius: 999,
    phoneOnly: true,
  },
  {
    id: "profile",
    target: "profile",
    get title() {
      return i18n.t("onboarding:tour.profile.title");
    },
    get body() {
      return i18n.t("onboarding:tour.profile.body");
    },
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
    get title() {
      return i18n.t("onboarding:tour.providers.title");
    },
    get body() {
      return i18n.t("onboarding:tour.providers.body");
    },
    side: "bottom",
    pet: "listening",
    radius: 22,
    sidebar: false,
    settings: PROVIDERS_TAB,
    needsProvider: true,
    get cta() {
      return i18n.t("onboarding:cta.gotIt");
    },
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
  firstName ? i18n.t("onboarding:tour.goodbyeNamed", { name: firstName }) : i18n.t("onboarding:tour.goodbye");
