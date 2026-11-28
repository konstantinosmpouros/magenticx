import { type ReactNode } from "react";
import { motion } from "framer-motion";
import { ChevronRight } from "lucide-react";

// One row on the Skills hub — icon, title, subtitle, a count chip, and a
// trailing action button. The whole row is the button; the trailing element
// reads as "Manage"/"Create" and carries a chevron for affordance.
const SkillHubRow = ({
  icon,
  title,
  subtitle,
  meta,
  actionLabel,
  onClick,
  index,
  reduceMotion,
}: {
  icon: ReactNode;
  title: string;
  subtitle: string;
  meta?: string;
  actionLabel: string;
  onClick: () => void;
  index: number;
  reduceMotion: boolean;
}) => (
  <motion.button
    type="button"
    onClick={onClick}
    initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
    animate={reduceMotion ? { opacity: 1 } : { opacity: 1, y: 0 }}
    transition={{ duration: 0.22, ease: "easeOut", delay: index * 0.05 }}
    whileTap={reduceMotion ? undefined : { scale: 0.99 }}
    className="group flex w-full items-center gap-4 rounded-[1.4rem] bg-muted/30 px-5 py-4 text-left transition-colors hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring max-[639px]:gap-3 max-[639px]:px-4"
  >
    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-background/60 text-primary">
      {icon}
    </span>
    <div className="min-w-0 flex-1">
      <div className="flex items-center gap-2">
        <p className="truncate text-sm font-semibold text-foreground">{title}</p>
        {meta ? (
          <span className="shrink-0 rounded-full bg-background/60 px-2 py-0.5 text-[10px] font-medium tabular-nums text-muted-foreground">
            {meta}
          </span>
        ) : null}
      </div>
      <p className="truncate text-xs text-muted-foreground">{subtitle}</p>
    </div>
    {/* On phones the row itself is the tap target — collapse the pill to the
            chevron so the title isn't squeezed into an ellipsis by two shrink-0
            neighbors (meta badge + action label). */}
    <span className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-background/60 px-3 py-1.5 text-xs font-medium text-foreground transition-colors group-hover:bg-background max-[639px]:px-1.5">
      <span className="max-[639px]:hidden">{actionLabel}</span>
      <ChevronRight className="h-3.5 w-3.5" aria-hidden />
    </span>
  </motion.button>
);

export default SkillHubRow;
