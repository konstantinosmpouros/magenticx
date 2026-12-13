import type { ComponentType, ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

/** A quiet chip on a server's page: what it is (MCP server, its category, how it signs in). */
export function PageChip({
  icon: Icon,
  children,
  className,
}: {
  icon?: ComponentType<{ className?: string }>;
  children: ReactNode;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-6 items-center gap-1 rounded-full bg-muted px-2.5 text-[11.5px] font-medium text-muted-foreground ring-1 ring-inset ring-border/60",
        className,
      )}
    >
      {Icon ? (
        <span aria-hidden className="inline-flex">
          <Icon className="h-3 w-3" />
        </span>
      ) : null}
      {children}
    </span>
  );
}
