/**
 * A starter template on the start page (the preview's `TemplateCard`): its
 * graph in miniature on top (lit while hovered or focused), then the
 * category, the name and one or two lines on what it does. A click opens the
 * builder seeded from it. A card-sized button with a picture, so no shadcn
 * component fits; the chrome matches the shared `StartCard`.
 */
import * as React from "react";
import { motion, useReducedMotion } from "framer-motion";

import type { WorkflowStarterTemplate } from "@/shared/lib/types";
import { EASE_ENTER } from "@/shared/lib/motion/panels";
import { WorkflowMiniGraph } from "@/shared/ui/workflow-mini-graph";
import { useTranslation } from "react-i18next";

export function WorkflowTemplateCard({
  template,
  index,
  onOpen,
}: {
  template: WorkflowStarterTemplate;
  index: number;
  onOpen: () => void;
}) {
  const { t } = useTranslation("workflows");
  const reduce = useReducedMotion() ?? false;
  const [lit, setLit] = React.useState(false);
  return (
    <motion.button
      type="button"
      onClick={onOpen}
      onHoverStart={() => setLit(true)}
      onHoverEnd={() => setLit(false)}
      onFocus={() => setLit(true)}
      onBlur={() => setLit(false)}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: EASE_ENTER, delay: 0.04 * index }}
      data-testid="workflow-template"
      className="group/tpl flex flex-col overflow-hidden rounded-[1.3rem] border border-border bg-card text-left transition-[border-color,box-shadow,transform] duration-200 focus-ring [@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:border-primary/40 [@media(hover:hover)]:hover:shadow-[0_16px_36px_-24px_hsl(var(--foreground)/0.5)]"
    >
      <div className="relative border-b border-border/70 bg-background/50 px-3 py-4">
        <WorkflowMiniGraph spec={template.spec} lit={lit} />
      </div>
      <div className="flex flex-1 flex-col gap-1 px-4 py-3">
        <span className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted-foreground">
          {t(`starter.category.${template.category}`)}
        </span>
        <span className="text-sm font-semibold text-foreground">{template.name}</span>
        <span className="line-clamp-2 text-[12.5px] leading-5 text-muted-foreground">
          {template.blurb}
        </span>
      </div>
    </motion.button>
  );
}
