/**
 * One of the start page's big choices (Blank workflow; Describe it from R10):
 * an icon plate, a title with an arrow that nudges on hover, one line on what
 * it leads to. A card-sized button, so shadcn's Button does not fit; the
 * chrome is the app's card (border, `bg-card`, the hover lift the template
 * cards share).
 */
import type { ComponentType, ReactNode } from "react";
import { motion, useReducedMotion } from "framer-motion";
import { ArrowRight } from "lucide-react";

import { EASE_ENTER } from "@/shared/lib/motion/panels";

export function StartChoice({
  icon: Icon,
  title,
  blurb,
  onClick,
  badge,
  index,
}: {
  icon: ComponentType<{ className?: string }>;
  title: string;
  blurb: string;
  onClick: () => void;
  badge?: ReactNode;
  /** Its place in the row: the entrance is staggered by it. */
  index: number;
}) {
  const reduce = useReducedMotion() ?? false;
  return (
    <motion.button
      type="button"
      onClick={onClick}
      initial={reduce ? { opacity: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.24, ease: EASE_ENTER, delay: 0.05 * index }}
      className="group/choice flex min-h-[8.5rem] flex-col items-start gap-3 rounded-[1.3rem] border border-border bg-card p-5 text-left transition-[border-color,box-shadow,transform] duration-200 focus-ring [@media(hover:hover)]:hover:-translate-y-0.5 [@media(hover:hover)]:hover:border-primary/50 [@media(hover:hover)]:hover:shadow-[0_16px_36px_-24px_hsl(var(--foreground)/0.5)]"
    >
      <span className="flex w-full items-center gap-2">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        {badge ? <span className="ml-auto">{badge}</span> : null}
      </span>
      <span className="min-w-0">
        <span className="flex items-center gap-1.5 text-base font-semibold text-foreground">
          {title}
          <ArrowRight
            className="h-4 w-4 text-muted-foreground transition-transform duration-200 group-hover/choice:translate-x-0.5"
            aria-hidden
          />
        </span>
        <span className="mt-1 block text-[13px] leading-5 text-muted-foreground">{blurb}</span>
      </span>
    </motion.button>
  );
}
