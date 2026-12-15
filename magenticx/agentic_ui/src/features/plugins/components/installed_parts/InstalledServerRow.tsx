import type { MotionProps } from "framer-motion";
import { useTranslation } from "react-i18next";
import { ChevronRight } from "lucide-react";

import { McpServerTile } from "@/shared/ui/McpServerTile";
import { McpStatusDot } from "@/shared/ui/McpStatusDot";
import { ToggleSwitch } from "@/shared/ui/surfaces";
import { serverStatus } from "@/shared/lib/mcpStatus";
import { cn } from "@/shared/lib/utils";
import type { McpServer } from "@/shared/lib/types";
import { toolsOn } from "@/features/plugins/lib/mcpServers";
import { PluginRow } from "../plugins_parts/PluginRow";

/**
 * One added MCP server on Installed (plan 51, v4's compact row): its logo,
 * its name over its state after a status dot — the status in words when it
 * needs anything, else how many of its tools are on — then the switch that
 * turns the whole server on or off for every agent, and ›. The row opens
 * the server's page; the switch is its own target above it.
 */
export function InstalledServerRow({
  server,
  busy,
  onOpen,
  onSetEnabled,
  motionProps,
}: {
  server: McpServer;
  busy: boolean;
  onOpen: () => void;
  onSetEnabled: (enabled: boolean) => void;
  motionProps: MotionProps;
}) {
  const { t } = useTranslation("plugins");
  const status = serverStatus(server);
  return (
    <PluginRow
      tile={<McpServerTile host={server.logoHost} name={server.name} size="lg" />}
      name={server.name}
      onOpen={onOpen}
      motionProps={motionProps}
      lineClassName={cn(
        "flex min-w-0 items-center gap-1.5 tabular-nums",
        status.tone === "attention" && "text-warning",
        status.tone === "error" && "text-destructive",
      )}
      line={
        <>
          <McpStatusDot status={status} className="size-1.5 shrink-0" />
          <span className="truncate">
            {status.tone === "ok" ? (
              <>
                <span className="sr-only">{status.label} · </span>
                {t("installed.toolsOn", { on: toolsOn(server), count: server.tools.length })}
              </>
            ) : (
              status.label
            )}
          </span>
        </>
      }
      end={
        <>
          <ToggleSwitch
            checked={server.enabled}
            disabled={busy}
            onToggle={() => onSetEnabled(!server.enabled)}
            label={t("installed.onForAgents", { name: server.name })}
          />
          <ChevronRight
            className="pointer-events-none h-4 w-4 text-muted-foreground/70 transition-transform group-hover/row:translate-x-0.5 motion-reduce:transition-none"
            aria-hidden
          />
        </>
      }
    />
  );
}
