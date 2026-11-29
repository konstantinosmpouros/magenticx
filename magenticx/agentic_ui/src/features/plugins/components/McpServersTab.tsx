import { useState } from "react";

import { useIsMobile } from "@/shared/hooks/use-mobile";
import type { McpServer } from "@/shared/lib/types";
import { useMcpServers } from "@/features/plugins/hooks/useMcpServers";
import { useRowMotion } from "@/features/plugins/hooks/useRowMotion";
import { PluginsList } from "./plugins_parts/PluginsList";
import { McpServerDetails } from "./mcp_parts/McpServerDetails";
import { McpServerRow } from "./mcp_parts/McpServerRow";
import {
  McpServersEmpty,
  McpServersError,
  McpServersSkeleton,
  McpServersUnavailable,
} from "./mcp_parts/McpServersStates";

/**
 * Plugins → MCP servers (plan 39): the servers the platform offers, one row
 * each in the page's list card, installed into your library or not.
 *
 * A row opens in place to list the server's tools; Details opens a sheet with
 * the whole picture and Install / Remove (on a phone the row itself opens it).
 * Installing is what puts a server's tools on your agents' Tools tabs; each
 * agent then switches them on or off. An agent whose own definition lists a
 * server loads it whether or not it is installed (Q6), and its Tools tab says
 * so.
 */
export default function McpServersTab({ userId }: { userId: string | null }) {
  const compact = useIsMobile();
  const rowMotion = useRowMotion(0.06);
  const mcp = useMcpServers(userId);
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  // The sheet's server is kept while it closes, so its exit animation still
  // has content; `detailOpen` alone opens and closes it.
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailOpen, setDetailOpen] = useState(false);

  if (mcp.loading) return <McpServersSkeleton />;
  if (!mcp.data) {
    return mcp.error ? <McpServersError onRetry={mcp.retry} /> : null;
  }

  const { available, servers } = mcp.data;
  const detail = servers.find((server) => server.id === detailId) ?? null;
  const openDetails = (serverId: string) => {
    setDetailId(serverId);
    setDetailOpen(true);
  };
  const install = (server: McpServer) => void mcp.install(server);
  const remove = (server: McpServer) => void mcp.remove(server);

  return (
    <div className="space-y-3">
      {!available ? <McpServersUnavailable onRetry={mcp.retry} /> : null}

      {servers.length === 0 ? (
        // Unreachable already said why the list is empty; say nothing twice.
        available ? (
          <McpServersEmpty />
        ) : null
      ) : (
        <PluginsList label="MCP servers">
          {servers.map((server, index) => (
            <McpServerRow
              key={server.id}
              server={server}
              busy={mcp.isBusy(server.id)}
              compact={compact}
              expanded={Boolean(expanded[server.id])}
              onToggle={() => setExpanded((prev) => ({ ...prev, [server.id]: !prev[server.id] }))}
              onDetails={() => openDetails(server.id)}
              onInstall={install}
              onRemove={remove}
              motionProps={rowMotion(index)}
            />
          ))}
        </PluginsList>
      )}

      <McpServerDetails
        server={detail}
        open={detailOpen}
        compact={compact}
        busy={detail ? mcp.isBusy(detail.id) : false}
        onOpenChange={setDetailOpen}
        onInstall={install}
        onRemove={remove}
      />
    </div>
  );
}
