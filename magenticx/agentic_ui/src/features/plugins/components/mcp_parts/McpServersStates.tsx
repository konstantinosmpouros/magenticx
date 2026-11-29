import { CloudOff, Plug, RotateCw } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { Skeleton } from "@/shared/ui/skeleton";
import { SoftPanel } from "@/shared/ui/surfaces";

/**
 * The MCP servers tab's non-list states: the first load (skeleton cards in the
 * cards' own shape), the servers being out of reach (a calm notice — it is the
 * gateway, not the page, and installs you already have keep working), a failed
 * request (with Try again), and nothing offered at all.
 */

export function McpServersSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true" aria-label="Loading MCP servers">
      {[0, 1, 2].map((row) => (
        <SoftPanel key={row} className="flex items-start gap-3.5 p-4">
          <Skeleton className="h-11 w-11 shrink-0 rounded-2xl" />
          <div className="min-w-0 flex-1 space-y-2">
            <Skeleton className="h-3.5 w-36" />
            <Skeleton className="h-3 w-full" />
            <Skeleton className="h-3 w-1/2" />
          </div>
          <Skeleton className="h-8 w-20 shrink-0 rounded-md" />
        </SoftPanel>
      ))}
    </div>
  );
}

/** `available: false` — the servers can't be reached right now. Informative, not alarming. */
export function McpServersUnavailable({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="status">
      <SoftPanel className="flex items-start gap-3 px-4 py-3 max-[480px]:flex-wrap">
        <CloudOff className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-foreground">
            MCP servers can't be reached right now
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
            The servers you installed stay in your library, and your agents use them again as soon
            as they are back. Nothing on your side needs to change.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={onRetry}
          className="h-8 shrink-0 gap-1.5 px-3 text-xs [@media(pointer:coarse)]:min-h-11"
        >
          <RotateCw className="h-3.5 w-3.5" aria-hidden />
          Check again
        </Button>
      </SoftPanel>
    </div>
  );
}

export function McpServersError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <SoftPanel className="flex flex-col items-start gap-2 px-4 py-4">
      <p className="text-sm text-foreground">Could not load the MCP servers.</p>
      <p className="text-xs text-muted-foreground">{message}</p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={onRetry}
        className="h-8 gap-1.5 px-3 text-xs [@media(pointer:coarse)]:min-h-11"
      >
        <RotateCw className="h-3.5 w-3.5" aria-hidden />
        Try again
      </Button>
    </SoftPanel>
  );
}

/** The platform offers no server (MCP is off on this deployment, or none is set up). */
export function McpServersEmpty({ onBrowseSkills }: { onBrowseSkills: () => void }) {
  return (
    <SoftPanel className="px-6 py-10 text-center">
      <span className="mx-auto mb-2 flex h-10 w-10 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <Plug size={18} aria-hidden />
      </span>
      <p className="text-sm font-semibold text-foreground">No MCP servers offered yet</p>
      <p className="mx-auto mt-1 max-w-sm text-sm text-muted-foreground">
        This workspace has no MCP servers to install right now. Your agents still have their
        built-in tools, and skills can teach them more.
      </p>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={onBrowseSkills}
        className="mt-4 h-8 px-3 text-xs [@media(pointer:coarse)]:min-h-11"
      >
        Browse skills
      </Button>
    </SoftPanel>
  );
}
