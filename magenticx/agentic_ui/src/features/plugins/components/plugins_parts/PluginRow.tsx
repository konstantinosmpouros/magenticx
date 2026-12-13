import type { ReactNode } from "react";
import { motion, type MotionProps } from "framer-motion";

import { cn } from "@/shared/lib/utils";

/** The two-column list the compact rows sit in, on Browse and Installed. */
export function RowGrid({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="grid gap-x-8 gap-y-0.5 sm:grid-cols-2">
      {children}
    </ul>
  );
}

/**
 * One compact row (plan 51, v4): a logo, the name over one line, and what
 * sits at its end (Browse: a quiet + or ✓; Installed: a switch and ›). The
 * name is the row's one link, stretched over the whole row; the end sits
 * above it, so its controls stay their own targets.
 */
export function PluginRow({
  tile,
  name,
  line,
  lineClassName,
  onOpen,
  end,
  motionProps,
}: {
  tile: ReactNode;
  name: string;
  line: ReactNode;
  /** The line's tone (a status that needs the user is warning-coloured). */
  lineClassName?: string;
  onOpen: () => void;
  end?: ReactNode;
  motionProps: MotionProps;
}) {
  return (
    <motion.li {...motionProps} className="min-w-0">
      <article
        aria-label={name}
        className="group/row relative flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:py-2.5"
      >
        {tile}
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-sm font-semibold text-foreground">
            <button
              type="button"
              onClick={onOpen}
              className="text-left outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-ring"
            >
              {name}
            </button>
          </h3>
          <div className={cn("truncate text-[13px] text-muted-foreground", lineClassName)}>{line}</div>
        </div>
        {end ? <div className="relative z-10 flex shrink-0 items-center gap-1">{end}</div> : null}
      </article>
    </motion.li>
  );
}
