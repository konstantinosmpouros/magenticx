import { CloudOff, Plug, RotateCw } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { PluginsList } from "../plugins_parts/PluginsList";

/**
 * The MCP servers tab's non-list states: the first load (skeleton rows in the
 * rows' own shape), the servers being out of reach (a calm notice — it is the
 * gateway, not the page, and installs you already have keep working), a failed
 * request (with Try again; never the raw backend text), and nothing offered.
 */

export function McpServersSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading MCP servers">
      <PluginsList label="MCP servers">
        {[0, 1].map((row) => (
          <li key={row} className="flex items-center gap-3 px-5 py-4">
            <Skeleton className="h-9 w-9 shrink-0 rounded-[10px]" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className="h-3.5 w-36" />
              <Skeleton className="h-3 w-2/3" />
            </div>
            <Skeleton className="h-9 w-20 shrink-0 rounded-full" />
          </li>
        ))}
      </PluginsList>
    </div>
  );
}

/** `available: false` — the servers can't be reached right now. Informative, not alarming. */
export function McpServersUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div
      role="status"
      className="flex items-center gap-3 rounded-[1.4rem] border border-border/70 px-5 py-3.5 max-[480px]:flex-wrap"
    >
      <CloudOff className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-foreground">
          MCP servers can't be reached right now
        </p>
        <p className="mt-0.5 text-xs text-muted-foreground">
          Your installed servers stay installed.
        </p>
      </div>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={onRetry}
        className="h-8 shrink-0 gap-1.5 rounded-full px-3 text-xs"
      >
        <RotateCw aria-hidden />
        Check again
      </Button>
    </div>
  );
}

export function McpServersError({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-[1.4rem] border border-border/70 px-5 py-5 text-sm text-foreground">
      Couldn't load the MCP servers.
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={onRetry}
        className="h-8 gap-1.5 rounded-full px-3 text-xs"
      >
        <RotateCw aria-hidden />
        Try again
      </Button>
    </div>
  );
}

/** The platform offers no server (MCP is off on this deployment, or none is set up). */
export function McpServersEmpty() {
  return (
    <div className="rounded-[1.4rem] border border-border/70 px-6 py-10 text-center">
      <span className="mx-auto mb-3 flex h-10 w-10 items-center justify-center rounded-xl bg-muted text-muted-foreground">
        <Plug size={18} aria-hidden />
      </span>
      <p className="text-sm text-muted-foreground">No servers here yet. An admin can add them.</p>
    </div>
  );
}
