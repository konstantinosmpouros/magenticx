import { ChevronDown } from "lucide-react";

import { cn } from "@/shared/lib/utils";

/**
 * The chevron on a Plugins row that opens in place (a server's tools, a
 * built-in skill, the built-in fold): it turns over as the row opens. A CSS
 * transform transition, so it costs no layout.
 */
export function RowChevron({ open, className }: { open: boolean; className?: string }) {
  return (
    <ChevronDown
      aria-hidden
      className={cn(
        "h-4 w-4 shrink-0 text-muted-foreground transition-transform duration-200 ease-out",
        open && "rotate-180",
        className,
      )}
    />
  );
}
