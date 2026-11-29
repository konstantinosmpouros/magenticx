import { Loader2 } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";

/**
 * Install or Remove for one MCP server, on its row and in its Details panel.
 *
 * Install is the primary pill, Remove the outlined one. Remove asks nothing:
 * it only takes the server out of your library — every agent's per-tool
 * choices are kept and come back on a reinstall — so it is a reversible
 * toggle, not a deletion.
 *
 * One button that changes in place, so the row never reflows: both labels and
 * the spinner share one grid cell, which makes the pill as wide as its widest
 * label in every state, and the state change is a crossfade. Fill, border and
 * text colour move together in one 150ms transition (both looks carry a 1px
 * border, so nothing shifts by a pixel). While the write is saved the list
 * already shows the new state (optimistic); the pill keeps the look of the
 * action that was pressed, its label giving way to a spinner, and only takes
 * the next look once the write lands.
 */
export function McpInstallButton({
  server,
  busy,
  onInstall,
  onRemove,
  className,
}: {
  server: McpServer;
  busy: boolean;
  onInstall: (server: McpServer) => void;
  onRemove: (server: McpServer) => void;
  className?: string;
}) {
  const { installed, name } = server;
  // Busy, `installed` is already the new state: installing looks like the
  // Install that was pressed, removing like the Remove.
  const primary = busy ? installed : !installed;
  const label = busy
    ? `${installed ? "Installing" : "Removing"} ${name}`
    : `${installed ? "Remove" : "Install"} ${name}`;

  return (
    <Button
      type="button"
      variant="outline"
      disabled={busy}
      aria-busy={busy || undefined}
      aria-label={label}
      onClick={() => (installed ? onRemove(server) : onInstall(server))}
      className={cn(
        "h-9 min-w-[5.75rem] rounded-full px-4 text-[13px] font-semibold",
        // Replaces the base `transition-colors`: the same properties plus the
        // press scale, at one duration.
        "transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.97] motion-reduce:transition-none",
        // The spinner says it is busy; dimming the pill too would flash it.
        "disabled:cursor-wait disabled:opacity-100",
        primary &&
          "border-primary bg-primary text-primary-foreground hover:bg-primary/90 hover:text-primary-foreground",
        className,
      )}
    >
      <span aria-hidden className="grid place-items-center [grid-template-areas:'stack']">
        <span
          className={cn(
            "transition-opacity duration-150 [grid-area:stack] motion-reduce:transition-none",
            !busy && !installed ? "opacity-100" : "opacity-0",
          )}
        >
          Install
        </span>
        <span
          className={cn(
            "transition-opacity duration-150 [grid-area:stack] motion-reduce:transition-none",
            !busy && installed ? "opacity-100" : "opacity-0",
          )}
        >
          Remove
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
