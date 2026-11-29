import { motion } from "framer-motion";

import type { AutomationTemplate } from "@/shared/lib/types";
import { EASE_ENTER } from "@/shared/lib/motion/panels";

/**
 * One template in the Templates grid: its name and when it runs. A click
 * opens the New schedule panel filled in from it — the panel is the preview.
 * Flat, like the list above it: a border that warms on hover, no lift.
 */
export function TemplateCard({
  template,
  onUse,
  index,
  reduceMotion,
}: {
  template: AutomationTemplate;
  onUse: (template: AutomationTemplate) => void;
  index: number;
  reduceMotion: boolean;
}) {
  return (
    <motion.button
      type="button"
      onClick={() => onUse(template)}
      data-testid="template-card"
      title={template.description}
      initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={
        reduceMotion
          ? { duration: 0 }
          : { duration: 0.3, ease: EASE_ENTER, delay: Math.min(0.12 + index * 0.04, 0.36) }
      }
      whileTap={reduceMotion ? undefined : { scale: 0.98 }}
      className="flex h-full min-w-0 flex-col rounded-2xl border border-border bg-card px-3.5 py-3 text-left transition-colors duration-150 focus-ring supports-[hover:hover]:hover:border-primary/35 supports-[hover:hover]:hover:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:min-h-11"
    >
      <span className="truncate text-[13.5px] font-semibold text-foreground">{template.label}</span>
      <span className="mt-0.5 truncate text-xs text-muted-foreground">{template.scheduleLabel}</span>
    </motion.button>
  );
}
