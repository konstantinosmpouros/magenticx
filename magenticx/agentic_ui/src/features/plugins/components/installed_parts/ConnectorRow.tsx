import type { MotionProps } from "framer-motion";

import { McpServerTile } from "@/shared/ui/McpServerTile";
import { serverStatus } from "@/shared/lib/mcpStatus";
import type { McpServer } from "@/shared/lib/types";
import { accountLabel } from "@/features/plugins/lib/connectorAccess";
import { PluginRow } from "../plugins_parts/PluginRow";
import { statusTone } from "./rowTone";

/**
 * One of "Your accounts" (plan 53): the service, and whose account it is with
 * what it may do, or what it needs. Off dims the row and says so. The row
 * opens the connector's page, where its switches are.
 */
export function ConnectorRow({
  server,
  onOpen,
  motionProps,
}: {
  server: McpServer;
  onOpen: () => void;
  motionProps: MotionProps;
}) {
  const status = serverStatus(server);
  const needsWords = status.tone === "attention" || status.tone === "error";
  return (
    <PluginRow
      tile={<McpServerTile host={server.logoHost} name={server.name} size="lg" />}
      name={server.name}
      dimmed={!server.enabled}
      onOpen={onOpen}
      motionProps={motionProps}
      lineClassName={statusTone(status)}
      line={needsWords || !server.oauth ? status.label : accountLabel(server, status.label)}
      end={server.enabled ? undefined : status.label}
    />
  );
}
