import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "@/shared/lib/utils";

/**
 * A small status chip on a Plugins row: a skill's source (Custom in the
 * accent, Catalogue neutral), Installed, Always on. Text first, so colour is
 * never the only signal. Written here because shadcn's Badge is a filled pill
 * with a border, and these are quiet tinted labels.
 */
export function PluginsChip({
  tone = "neutral",
  className,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLSpanElement>, "children"> & {
  tone?: "neutral" | "accent";
  children: ReactNode;
}) {
  return (
    <span
      {...rest}
      className={cn(
        "inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-medium leading-4",
        tone === "accent" && "bg-primary/10 text-primary",
        tone === "neutral" && "bg-muted text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}
