import type { ReactNode } from "react";
import { motion, type MotionProps } from "framer-motion";
import { ChevronRight } from "lucide-react";

import { cn } from "@/shared/lib/utils";

/** The two-column list the compact rows sit in; their hover reaches past it, so the logos line up with the headings. */
export function RowGrid({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul aria-label={label} className="-mx-2 grid gap-x-6 gap-y-1 sm:grid-cols-2">
      {children}
    </ul>
  );
}

/** The end of a row that only opens its page. */
export const RowEnd = () => <ChevronRight className="h-4 w-4 opacity-60" aria-hidden />;

/**
 * One compact row (plan 51, v4): a logo, the name over one line, and what
 * sits at its end (a quiet +, a ›, or the one action it needs). The name is
 * the row's one link, stretched over the whole row; a button at the end sits
 * above it, so it stays its own target.
 */
export function PluginRow({
  tile,
  name,
  line,
  lineClassName,
  onOpen,
  end,
  dimmed = false,
  motionProps,
}: {
  tile: ReactNode;
  name: string;
  line: ReactNode;
  /** The line's tone (a status that needs the user is warning-coloured). */
  lineClassName?: string;
  onOpen: () => void;
  end?: ReactNode;
  /** Switched off: the logo and the name step back. */
  dimmed?: boolean;
  motionProps: MotionProps;
}) {
  return (
    <motion.li {...motionProps} className="min-w-0">
      <article
        aria-label={name}
        className="group/row relative flex items-center gap-3 rounded-xl px-2 py-2 transition-colors hover:bg-[hsl(var(--hover-surface))] [@media(pointer:coarse)]:py-2.5"
      >
        <span className={cn("flex shrink-0", dimmed && "opacity-40")}>{tile}</span>
        <div className="min-w-0 flex-1">
          <h3 className={cn("truncate text-sm font-semibold", dimmed ? "text-muted-foreground" : "text-foreground")}>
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
        {end ? <div className="pointer-events-none relative z-10 flex shrink-0 items-center text-muted-foreground [&_button]:pointer-events-auto">{end}</div> : null}
      </article>
    </motion.li>
  );
}
