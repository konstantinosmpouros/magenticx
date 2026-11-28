import { motion, useReducedMotion } from "framer-motion";

import { useMcpServers } from "@/features/plugins/hooks/useMcpServers";
import { installedCount } from "@/features/plugins/lib/mcpServers";
import { McpServerCard } from "./mcp_parts/McpServerCard";
import {
  McpServersEmpty,
  McpServersError,
  McpServersSkeleton,
  McpServersUnavailable,
} from "./mcp_parts/McpServersStates";

/**
 * Plugins → MCP servers (plan 39): the servers the platform offers, one card
 * each, installed into your library or not.
 *
 * Installing is what puts a server's tools on your agents' Tools tabs; each
 * agent then switches them on or off. An agent whose own definition lists a
 * server loads it whether or not it is installed (Q6), and its Tools tab says
 * so. Replaces the read-only Settings → MCP Servers list.
 */
export default function McpServersTab({
  userId,
  onBrowseSkills,
}: {
  userId: string | null;
  /** The empty state's way on: the Skills tab. */
  onBrowseSkills: () => void;
}) {
  const reduceMotion = Boolean(useReducedMotion());
  const mcp = useMcpServers(userId);

  if (mcp.loading) return <McpServersSkeleton />;
  if (!mcp.data) {
    return mcp.error ? <McpServersError message={mcp.error} onRetry={mcp.retry} /> : null;
  }

  const { available, servers } = mcp.data;
  const installed = installedCount(servers);

  return (
    <div className="space-y-3">
      {!available ? <McpServersUnavailable onRetry={mcp.retry} /> : null}

      {servers.length === 0 ? (
        // Unreachable already said why the list is empty; say nothing twice.
        available ? <McpServersEmpty onBrowseSkills={onBrowseSkills} /> : null
      ) : (
        <>
          <p className="px-1 text-xs text-muted-foreground">
            <span className="font-medium tabular-nums text-foreground">
              {installed} of {servers.length} installed.
            </span>{" "}
            An installed server&apos;s tools show on your agents&apos; Tools tabs, where you switch
            them on or off.
          </p>
          <ul className="space-y-3" aria-label="MCP servers">
            {servers.map((server, index) => (
              <motion.li
                key={server.id}
                initial={reduceMotion ? { opacity: 0 } : { opacity: 0, y: 8 }}
                animate={{
                  opacity: 1,
                  y: 0,
                  transition: {
                    duration: reduceMotion ? 0.1 : 0.22,
                    ease: "easeOut",
                    delay: reduceMotion ? 0 : Math.min(index, 8) * 0.035,
                  },
                }}
              >
                <McpServerCard
                  server={server}
                  busy={mcp.isBusy(server.id)}
                  onInstall={(s) => void mcp.install(s)}
                  onRemove={(s) => void mcp.remove(s)}
                  reduceMotion={reduceMotion}
                />
              </motion.li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
