import { motion, type MotionProps } from "framer-motion";
import { ChevronRight } from "lucide-react";

import { McpServerTile } from "@/shared/ui/McpServerTile";
import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { serverStatus } from "@/shared/lib/mcpStatus";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import { lastCheckedLine, toolsOn } from "@/features/plugins/lib/mcpServers";

/**
 * One added MCP server on Installed (plan 51): its logo, its name and what it is (category, or the host of a server added by URL),
 * then its state after a status dot — the status in words when it needs anything, else how many
 * of its tools are on and when it was last checked. The row opens the
 * server's page; the switch beside it (a sibling, never nested) turns the
 * whole server on or off for every agent.
 */
export function InstalledServerRow({
  server,
  subtitle,
  busy,
  onOpen,
  onSetEnabled,
  motionProps,
}: {
  server: McpServer;
  /** The fine category or the host, beside the name on wide screens. */
  subtitle: string | null;
  busy: boolean;
  onOpen: () => void;
  onSetEnabled: (enabled: boolean) => void;
  motionProps: MotionProps;
}) {
  const status = serverStatus(server);
  const checked = lastCheckedLine(server.lastCheckedAt);
  const on = toolsOn(server);
  return (
    <motion.li
      {...motionProps}
      className="group/row flex items-center gap-1.5 py-1.5 pl-2 pr-3 transition-colors hover:bg-[hsl(var(--hover-surface))] sm:pr-4"
    >
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left focus-ring [@media(pointer:coarse)]:min-h-11"
      >
        <McpServerTile host={server.logoHost} name={server.name} className="shrink-0" />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-center gap-2">
            <span className="truncate text-sm font-semibold text-foreground">{server.name}</span>
            {subtitle ? <span className="hidden truncate text-xs text-muted-foreground sm:inline">{subtitle}</span> : null}
          </span>
          <span
            className={cn(
              "mt-1 flex min-w-0 items-center gap-1.5 text-xs tabular-nums",
              status.tone === "attention" && "text-warning",
              status.tone === "error" && "text-destructive",
              (status.tone === "ok" || status.tone === "neutral") && "text-muted-foreground",
            )}
          >
            <McpStatusDot status={status} className="size-1.5" />
            <span className="truncate">
              {status.tone === "ok" ? (
                <>
                  <span className="sr-only">{status.label} · </span>
                  {on} of {server.tools.length} tools on
                  {checked ? <span className="hidden sm:inline"> · {checked.toLowerCase()}</span> : null}
                </>
              ) : (
                status.label
              )}
            </span>
          </span>
        </span>
        <ChevronRight
          className="h-4 w-4 shrink-0 text-muted-foreground/70 transition-transform group-hover/row:translate-x-0.5 motion-reduce:transition-none"
          aria-hidden
        />
      </button>
      <span className="px-1.5">
        <ToggleSwitch
          checked={server.enabled}
          disabled={busy}
          onToggle={() => onSetEnabled(!server.enabled)}
          label={`${server.name} on for agents`}
        />
      </span>
    </motion.li>
  );
}
