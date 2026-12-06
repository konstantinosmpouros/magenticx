import type { McpServer } from "@/shared/lib/types";

/**
 * One MCP server's status and address in words — shared because two features
 * show a server: Plugins → MCP servers (its row) and the agent builder's Tools
 * tab (its card). One rule, so a server never reads "Ready" in one place and
 * "Connect needed" in the other.
 */

/** What a server's chip says, and in which tone. Text first: colour is never the only signal. */
export type McpServerStatus = {
  label: string;
  tone: "ok" | "attention" | "error" | "neutral";
};

/**
 * One status per server, the most pressing first: something the user must do
 * (review changed tools, connect, add a key) before something that went wrong
 * on its own, before "all good".
 */
export function serverStatus(server: McpServer): McpServerStatus {
  if (!server.enabled) return { label: "Off", tone: "neutral" };
  if (server.pendingToolChange || server.health === "changed") {
    return { label: "Tools changed", tone: "attention" };
  }
  if (server.oauth?.state === "reconnect_needed") return { label: "Reconnect needed", tone: "attention" };
  if (server.oauth?.state === "connect_needed") return { label: "Connect needed", tone: "attention" };
  if (server.secret?.state === "missing") return { label: "Key needed", tone: "attention" };
  if (server.health === "blocked") return { label: "Address not allowed", tone: "error" };
  if (server.health === "unreachable") return { label: "Unreachable", tone: "error" };
  if (server.health === "auth_required") return { label: "Sign-in failed", tone: "error" };
  if (server.oauth?.state === "connected") return { label: "Connected", tone: "ok" };
  if (server.health === "ok") return { label: "Ready", tone: "ok" };
  return { label: "Not checked yet", tone: "neutral" };
}

/** The host a server's URL points at ("tools.example.com"), or null when there is none. */
export const serverHost = (url: string | null): string | null => {
  if (!url) return null;
  try {
    return new URL(url).host || null;
  } catch {
    return null;
  }
};
