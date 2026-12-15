import {
  Activity,
  BookOpen,
  ClipboardList,
  Moon,
  Newspaper,
  Sunrise,
  Telescope,
  TrendingUp,
} from "lucide-react";

import type { AutomationTemplate } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";

type TemplateId =
  | "daily-briefing"
  | "weekday-standup"
  | "end-of-day-recap"
  | "research-watch"
  | "news-digest"
  | "weekly-report"
  | "knowledge-refresh"
  | "periodic-monitor";

/**
 * A template whose words (name, line, schedule, instructions) are read from
 * the `automations` catalogue when shown, so they follow the interface
 * language; never at module load.
 */
function template(
  id: TemplateId,
  fields: Omit<
    AutomationTemplate,
    "id" | "kind" | "label" | "description" | "instructions" | "scheduleLabel" | "category"
  >,
): AutomationTemplate {
  return {
    id,
    kind: "schedule",
    ...fields,
    get label() {
      return i18n.t(`automations:templates.items.${id}.label`);
    },
    get description() {
      return i18n.t(`automations:templates.items.${id}.description`);
    },
    get instructions() {
      return i18n.t(`automations:templates.items.${id}.instructions`);
    },
    get scheduleLabel() {
      return i18n.t(`automations:templates.items.${id}.schedule`);
    },
    category: "System",
  };
}

/**
 * The starter automations shown under "Start from a template" (and as the
 * empty state's main content). Choosing one opens the create dialog filled in
 * with these fields — the dialog is the preview, so there is no separate detail
 * view. Order matters: the compact section shows the first few, in this order.
 */
export const AUTOMATION_TEMPLATES: AutomationTemplate[] = [
  template("daily-briefing", {
    icon: Sunrise,
    scheduleKind: "cron",
    scheduleSpec: { cron_expr: "0 8 * * *" },
    targetMode: "bound",
  }),
  template("weekday-standup", {
    icon: ClipboardList,
    scheduleKind: "cron",
    scheduleSpec: { cron_expr: "0 9 * * 1-5" },
    targetMode: "bound",
  }),
  template("end-of-day-recap", {
    icon: Moon,
    scheduleKind: "cron",
    scheduleSpec: { cron_expr: "0 18 * * 1-5" },
    targetMode: "fresh",
  }),
  template("research-watch", {
    icon: Telescope,
    scheduleKind: "cron",
    scheduleSpec: { cron_expr: "0 9 * * *" },
    targetMode: "fresh",
  }),
  template("news-digest", {
    icon: Newspaper,
    scheduleKind: "cron",
    scheduleSpec: { cron_expr: "0 7 * * *" },
    targetMode: "fresh",
  }),
  template("weekly-report", {
    icon: TrendingUp,
    scheduleKind: "cron",
    scheduleSpec: { cron_expr: "0 9 * * 1" },
    targetMode: "bound",
  }),
  template("knowledge-refresh", {
    icon: BookOpen,
    scheduleKind: "cron",
    scheduleSpec: { cron_expr: "0 10 * * 5" },
    targetMode: "fresh",
  }),
  template("periodic-monitor", {
    icon: Activity,
    scheduleKind: "interval",
    scheduleSpec: { interval_seconds: 21600 },
    targetMode: "bound",
  }),
];

/** A template by id (the `?template=` deep link), or null when there is none. */
export const findTemplate = (id: string): AutomationTemplate | null =>
  AUTOMATION_TEMPLATES.find((entry) => entry.id === id) ?? null;
