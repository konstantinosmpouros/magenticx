import type { MotionProps } from "framer-motion";
import { useTranslation } from "react-i18next";

import { McpServerTile } from "@/shared/ui/McpServerTile";
import { serverHost, serverStatus } from "@/shared/lib/mcpStatus";
import type { McpServer } from "@/shared/lib/types";
import { toolsOn } from "@/features/plugins/lib/mcpServers";
import { PluginRow } from "../plugins_parts/PluginRow";
import { statusTone } from "./rowTone";

/**
 * One MCP server the user has, drawn like its row in the full list: its logo,
 * its name and what it is for. It says more only when there is something to
 * say: what it needs, that it is off (the row dims), or that some of its
 * tools are. The row opens the server's page, where its switches are.
 */
export function InstalledServerRow({
  server,
  description,
  onOpen,
  motionProps,
}: {
  server: McpServer;
  /** Its catalogue entry's line; a server added by its URL has none and shows its address. */
  description: string | null;
  onOpen: () => void;
  motionProps: MotionProps;
}) {
  const { t } = useTranslation("plugins");
  const status = serverStatus(server);
  const needsWords = status.tone === "attention" || status.tone === "error";
  const on = toolsOn(server);
  const partly = server.enabled && !needsWords && on < server.tools.length;
  return (
    <PluginRow
      tile={<McpServerTile host={server.logoHost} name={server.name} size="lg" />}
      name={server.name}
      dimmed={!server.enabled}
      onOpen={onOpen}
      motionProps={motionProps}
      lineClassName={statusTone(status)}
      line={needsWords ? status.label : description || serverHost(server.url) || status.label}
      end={
        !server.enabled ? status.label : partly ? t("installed.toolsPartly", { on, count: server.tools.length }) : undefined
      }
    />
  );
}
