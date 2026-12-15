import * as React from "react";
import { ChevronDown } from "lucide-react";
import { useTranslation } from "react-i18next";

import type { AutomationTemplate } from "@/shared/lib/types";
import { cn } from "@/shared/lib/utils";
import { AUTOMATION_TEMPLATES } from "@/features/automations/lib/templates";
import { TemplateCard } from "@/features/automations/components/automations_parts/TemplateCard";

/** How many templates the compact section shows before "Show all". */
const COMPACT_COUNT = 4;

/**
 * "Templates": the template grid on the Schedules tab, under the list (or
 * under the empty state, where it is the main content).
 *
 * `compact` (the user has schedules) shows the first row with "Show all",
 * which expands in place; otherwise every template shows.
 */
export function TemplateSection({
  compact,
  onUse,
  reduceMotion,
}: {
  compact: boolean;
  onUse: (template: AutomationTemplate) => void;
  reduceMotion: boolean;
}) {
  const { t } = useTranslation("automations");
  const [expanded, setExpanded] = React.useState(false);
  const collapsible = compact && AUTOMATION_TEMPLATES.length > COMPACT_COUNT;
  const shown =
    collapsible && !expanded ? AUTOMATION_TEMPLATES.slice(0, COMPACT_COUNT) : AUTOMATION_TEMPLATES;
  const headingId = React.useId();

  return (
    <section aria-labelledby={headingId}>
      <div className="mb-2.5 flex items-center justify-between gap-3">
        <h2 id={headingId} className="text-sm font-semibold text-foreground">
          {t("templates.heading")}
        </h2>
        {collapsible ? (
          <button
            type="button"
            onClick={() => setExpanded((value) => !value)}
            aria-expanded={expanded}
            className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium text-muted-foreground transition-colors focus-ring [@media(hover:hover)]:hover:bg-[hsl(var(--hover-surface))] [@media(hover:hover)]:hover:text-foreground [@media(pointer:coarse)]:min-h-11"
          >
            {expanded ? t("templates.showFewer") : t("templates.showAll", { total: AUTOMATION_TEMPLATES.length })}
            <ChevronDown
              className={cn("h-3.5 w-3.5 transition-transform duration-200", expanded && "rotate-180")}
              aria-hidden
            />
          </button>
        ) : null}
      </div>
      <div className="grid grid-cols-1 gap-2.5 min-[420px]:grid-cols-2 lg:grid-cols-4">
        {shown.map((template, index) => (
          <TemplateCard
            key={template.id}
            template={template}
            index={index}
            reduceMotion={reduceMotion}
            onUse={onUse}
          />
        ))}
      </div>
    </section>
  );
}
