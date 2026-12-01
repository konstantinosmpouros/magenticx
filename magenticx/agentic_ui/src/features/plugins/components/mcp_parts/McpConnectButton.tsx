import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import { TOUCH_HIT } from "@/features/plugins/lib/styles";

/**
 * Connect or Reconnect for an OAuth server, on its row and in its Details
 * (plan 46). The same crossfading pill the tab used for Install / Remove
 * (plan 39): both labels and the spinner share one grid cell, so the pill is
 * as wide as its widest label in every state and the row never reflows; the
 * swap is a 150ms crossfade. While the sign-in runs in its popup the label
 * gives way to the spinner.
 */
export function McpConnectButton({
  server,
  action,
  busy,
  onConnect,
  className,
}: {
  server: McpServer;
  action: "connect" | "reconnect";
  /** The sign-in is running. */
  busy: boolean;
  onConnect: (server: McpServer) => void;
  className?: string;
}) {
  const label = busy
    ? `Connecting ${server.name}`
    : `${action === "connect" ? "Connect" : "Reconnect"} ${server.name}`;
  return (
    <Button
      type="button"
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={label}
      onClick={() => onConnect(server)}
      className={cn(
        "h-9 min-w-[6.5rem] rounded-full border border-primary px-4 text-[13px] font-semibold",
        "transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none",
        // The spinner says it is busy; dimming the pill too would flash it.
        "disabled:cursor-wait disabled:opacity-100",
        TOUCH_HIT,
        className,
      )}
    >
      <span aria-hidden className="grid place-items-center [grid-template-areas:'stack']">
        <span
          className={cn(
            "transition-opacity duration-150 [grid-area:stack] motion-reduce:transition-none",
            !busy && action === "connect" ? "opacity-100" : "opacity-0",
          )}
        >
          Connect
        </span>
        <span
          className={cn(
            "transition-opacity duration-150 [grid-area:stack] motion-reduce:transition-none",
            !busy && action === "reconnect" ? "opacity-100" : "opacity-0",
          )}
        >
          Reconnect
        </span>
        <Loader2
          className={cn(
            "transition-opacity duration-150 [grid-area:stack] motion-reduce:transition-none",
            busy ? "animate-spin opacity-100" : "opacity-0",
          )}
        />
      </span>
    </Button>
  );
}
