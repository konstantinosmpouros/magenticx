import { useId } from "react";
import { motion, type MotionProps } from "framer-motion";
import { ChevronRight } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import { toolSummary } from "@/features/plugins/lib/mcpServers";
import { ExpandPanel } from "../plugins_parts/ExpandPanel";
import { PluginsChip } from "../plugins_parts/PluginsChip";
import { RowChevron } from "../plugins_parts/RowChevron";
import { McpInstallButton } from "./McpInstallButton";
import { McpServerTile } from "./McpServerTile";
import { McpToolList } from "./McpToolList";

/**
 * One MCP server on the Plugins page: what it is, a one-line summary of its
 * tools, and Installed when it is in your library.
 *
 * On a wide screen the row opens in place to list its tools (the chevron turns
 * over), with Details and Install / Remove beside it. On a phone there is no
 * room for either: the whole row opens the Details sheet, which carries the
 * tools and Install / Remove.
 */
export function McpServerRow({
  server,
  busy,
  compact,
  expanded,
  onToggle,
  onDetails,
  onInstall,
  onRemove,
  motionProps,
}: {
  server: McpServer;
  /** Its install / remove is being saved. */
  busy: boolean;
  /** Phone layout: the row opens Details instead of expanding. */
  compact: boolean;
  expanded: boolean;
  onToggle: () => void;
  onDetails: () => void;
  onInstall: (server: McpServer) => void;
  onRemove: (server: McpServer) => void;
  motionProps: MotionProps;
}) {
  const toolsId = useId();
  const metaId = useId();
  const canExpand = server.tools.length > 0;

  const summary = (
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-sm font-semibold text-foreground">{server.name}</span>
        {/* Always there, faded in and out: popping in would shift the line. */}
        <PluginsChip
          tone="accent"
          aria-hidden={!server.installed}
          data-state={server.installed ? "shown" : "hidden"}
          className={cn(
            "transition-[opacity,transform] duration-150 ease-out motion-reduce:transition-none",
            server.installed ? "scale-100 opacity-100" : "scale-95 opacity-0",
          )}
        >
          Installed
        </PluginsChip>
      </span>
      <span id={metaId}>
        {server.description ? (
          <span className="mt-0.5 block truncate text-[13px] text-muted-foreground">
            {server.description}
          </span>
        ) : null}
        <span className="mt-1 block text-xs tabular-nums text-muted-foreground">
          {toolSummary(server.tools)}
        </span>
      </span>
    </span>
  );

  if (compact) {
    return (
      <motion.li {...motionProps}>
        <button
          type="button"
          onClick={onDetails}
          aria-label={`${server.name} details`}
          className="flex w-full items-center gap-3 px-4 py-3.5 text-left transition-colors duration-150 hover:bg-[hsl(var(--hover-surface))] focus-ring focus-visible:ring-inset"
        >
          {summary}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      </motion.li>
    );
  }

  return (
    <motion.li {...motionProps}>
      {/* The only surface that paints the row's hover. */}
      <div className="flex items-center gap-2 py-1.5 pl-2 pr-4 transition-colors duration-150 ease-out hover:bg-[hsl(var(--hover-surface))]">
        <button
          type="button"
          onClick={canExpand ? onToggle : onDetails}
          aria-expanded={canExpand ? expanded : undefined}
          aria-controls={canExpand ? toolsId : undefined}
          // The name alone: the description and tool count are read as its
          // description, not crammed into the button's name.
          aria-label={server.name}
          aria-describedby={metaId}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left focus-ring"
        >
          <RowChevron open={expanded} className={canExpand ? undefined : "invisible"} />
          <McpServerTile />
          {summary}
        </button>
        <Button
          type="button"
          variant="ghost"
          onClick={onDetails}
          aria-label={`${server.name} details`}
          className="h-8 rounded-full px-3 text-[13px] font-medium duration-150 ease-out hover:bg-[hsl(var(--hover-surface-strong))] hover:text-foreground"
        >
          Details
        </Button>
        <McpInstallButton server={server} busy={busy} onInstall={onInstall} onRemove={onRemove} />
      </div>
      {canExpand ? (
        <ExpandPanel
          open={expanded}
          id={toolsId}
          // A recessed band the full width of the row, its lines starting under
          // the server's name (pl-24 = the row's padding + chevron + tile + gaps),
          // so the tools read as part of this server, not a card inside a card.
          className="border-t border-border/50 bg-muted/40 py-3 pl-24 pr-5"
        >
          <McpToolList serverName={server.name} tools={server.tools} layout="inline" />
        </ExpandPanel>
      ) : null}
    </motion.li>
  );
}
