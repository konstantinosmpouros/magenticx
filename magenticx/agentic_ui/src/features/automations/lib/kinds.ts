/**
 * The automation kind registry: how each kind of automation reads on the
 * Automations page (its name, its rows' icon tile and its create action — read
 * at render in the interface language), and the page's
 * areas — one per kind.
 *
 * Why a registry: the page and its rows look a kind up here instead of
 * branching on it, so a new kind is one entry plus its row body — not a page
 * redesign. Only kinds that work today are registered; there are deliberately
 * no "coming soon" placeholders.
 */
import { CalendarClock, Workflow } from "lucide-react";

import { i18n } from "@/shared/lib/i18n";

import type {
  AutomationItem,
  AutomationKind,
  AutomationKindMeta,
  AutomationsArea,
} from "@/shared/lib/types";

export const AUTOMATION_KINDS: Record<AutomationKind, AutomationKindMeta> = {
  schedule: {
    id: "schedule",
    get label() {
      return i18n.t("automations:kinds.schedule.label");
    },
    icon: CalendarClock,
    get createLabel() {
      return i18n.t("automations:kinds.schedule.create");
    },
  },
  workflow: {
    id: "workflow",
    get label() {
      return i18n.t("automations:kinds.workflow.label");
    },
    icon: Workflow,
    get createLabel() {
      return i18n.t("automations:kinds.workflow.create");
    },
  },
};

/** A kind's registry entry. */
export const automationKind = (kind: AutomationKind): AutomationKindMeta => AUTOMATION_KINDS[kind];

/** A stable id for a list item, unique across kinds (React keys, scroll targets). */
export const automationItemId = (item: AutomationItem): string => {
  switch (item.kind) {
    case "schedule":
      return `schedule:${item.task.id}`;
    case "workflow":
      return `workflow:${item.workflow.id}`;
  }
};

/** The page's areas, in switch order, each with the kind it holds (words: `automations:areas.<id>`). */
export const AUTOMATION_AREAS: { id: AutomationsArea; kind: AutomationKind }[] = [
  { id: "schedules", kind: "schedule" },
  { id: "workflows", kind: "workflow" },
];

/** The area shown when the URL names none (or one that does not exist). */
export const DEFAULT_AUTOMATIONS_AREA: AutomationsArea = "schedules";

/** The kind an area holds. */
export const areaKind = (area: AutomationsArea): AutomationKind =>
  AUTOMATION_AREAS.find((entry) => entry.id === area)?.kind ?? "schedule";
