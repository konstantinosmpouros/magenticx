import { cn } from "@/shared/lib/utils";
import type { McpServerStatus } from "@/features/plugins/lib/mcpServers";

/**
 * A server's status as a small dot, like an online dot: green when it works,
 * amber when it needs the user, red when it fails, grey when off or not yet
 * checked. On the row it sits on the logo's corner (`overlay`), or before the
 * name where there is no logo (phones). The dot alone is colour, so the row
 * always carries the status in words too: spelled out under the name when it
 * needs attention, and for screen readers when all is well.
 */
export function McpStatusDot({
  status,
  overlay = false,
  className,
}: {
  status: McpServerStatus;
  overlay?: boolean;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      className={cn(
        "block size-2.5 shrink-0 rounded-full",
        overlay && "absolute -bottom-0.5 -right-0.5 size-3 ring-[2.5px] ring-card",
        status.tone === "ok" && "bg-success",
        status.tone === "attention" && "bg-warning",
        status.tone === "error" && "bg-destructive",
        status.tone === "neutral" && "bg-muted-foreground/60",
        className,
      )}
    />
  );
}
