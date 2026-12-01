import { useId } from "react";
import { motion, type MotionProps } from "framer-motion";
import { ChevronRight } from "lucide-react";

import { Button } from "@/shared/ui/button";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import type { McpServer } from "@/shared/lib/types";
import { connectAction, serverHost, toolSummary } from "@/features/plugins/lib/mcpServers";
import { ExpandPanel } from "../plugins_parts/ExpandPanel";
import { RowChevron } from "../plugins_parts/RowChevron";
import { McpConnectButton } from "./McpConnectButton";
import { McpHealthChip } from "./McpHealthChip";
import { McpServerTile } from "./McpServerTile";
import { McpToolList } from "./McpToolList";

/**
 * One of the user's MCP servers on the Plugins page (plan 46): its name and
 * status chip, its host and tool count, Connect / Reconnect when it needs a
 * sign-in, and its on/off switch.
 *
 * On a wide screen the row opens in place to list its tools (the chevron turns
 * over), with Details beside it. On a phone the row itself opens Details,
 * which carries everything else (Connect included: the chip says it is
 * needed); the switch stays on the row, a sibling of that button — never
 * nested in it.
 */
export function McpServerRow({
  server,
  busy,
  connecting,
  compact,
  expanded,
  onToggle,
  onDetails,
  onSetEnabled,
  onConnect,
  motionProps,
}: {
  server: McpServer;
  /** A write on this server is being saved. */
  busy: boolean;
  /** Its OAuth sign-in is running. */
  connecting: boolean;
  /** Phone layout: the row opens Details instead of expanding. */
  compact: boolean;
  expanded: boolean;
  onToggle: () => void;
  onDetails: () => void;
  onSetEnabled: (server: McpServer, enabled: boolean) => void;
  onConnect: (server: McpServer) => void;
  motionProps: MotionProps;
}) {
  const toolsId = useId();
  const metaId = useId();
  const canExpand = server.tools.length > 0;
  const host = serverHost(server.url);
  const connect = connectAction(server);

  const summary = (
    <span className="min-w-0 flex-1">
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate text-sm font-semibold text-foreground">{server.name}</span>
        <McpHealthChip server={server} />
      </span>
      <span id={metaId} className="mt-1 block truncate text-xs tabular-nums text-muted-foreground">
        {[server.kind === "builtin" ? "Built in" : host, toolSummary(server.tools)].filter(Boolean).join(" · ")}
      </span>
    </span>
  );

  const toggle = (
    <ToggleSwitch
      size="sm"
      checked={server.enabled}
      disabled={busy}
      onToggle={() => onSetEnabled(server, !server.enabled)}
      label={`${server.enabled ? "Turn off" : "Turn on"} ${server.name}`}
    />
  );

  if (compact) {
    return (
      <motion.li {...motionProps} className="flex items-center gap-2 pr-4">
        <button
          type="button"
          onClick={onDetails}
          aria-label={`${server.name} details`}
          aria-describedby={metaId}
          className="flex min-w-0 flex-1 items-center gap-3 py-3.5 pl-4 text-left transition-colors duration-150 hover:bg-[hsl(var(--hover-surface))] focus-ring focus-visible:ring-inset"
        >
          {summary}
          <ChevronRight className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
        </button>
        {toggle}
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
          // The name alone: the status, host and tool count are read as its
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
        {connect ? (
          <McpConnectButton server={server} action={connect} busy={connecting} onConnect={onConnect} />
        ) : null}
        {toggle}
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
