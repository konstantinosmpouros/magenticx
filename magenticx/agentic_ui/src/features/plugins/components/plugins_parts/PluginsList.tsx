import type { ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

/**
 * The one list container of the Plugins page: a rounded, bordered card whose
 * rows are split by hairlines. Your skills, the catalogue results and the MCP
 * servers all sit in it, so every list on the page reads as the same object.
 * A plain `ul` rather than a shadcn primitive: shadcn has no list card, and
 * this is only chrome around the rows.
 */
export function PluginsList({
  label,
  className,
  children,
}: {
  /** The list's accessible name (it usually sits under a visible heading). */
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <ul
      aria-label={label}
      className={cn(
        "overflow-hidden rounded-[1.4rem] border border-border/70 bg-card",
        "divide-y divide-border/50",
        className,
      )}
    >
      {children}
    </ul>
  );
}
