import type { McpServer } from "@/shared/lib/types";
import { i18n } from "@/shared/lib/i18n";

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

/** Each status's words in the `common` catalogue. */
const MCP_STATUS_WORDS = {
  off: "common:lib.mcpStatus.off",
  toolsChanged: "common:lib.mcpStatus.toolsChanged",
  reconnectNeeded: "common:lib.mcpStatus.reconnectNeeded",
  connectNeeded: "common:lib.mcpStatus.connectNeeded",
  keyNeeded: "common:lib.mcpStatus.keyNeeded",
  addressBlocked: "common:lib.mcpStatus.addressBlocked",
  unreachable: "common:lib.mcpStatus.unreachable",
  signInFailed: "common:lib.mcpStatus.signInFailed",
  connected: "common:lib.mcpStatus.connected",
  ready: "common:lib.mcpStatus.ready",
  notChecked: "common:lib.mcpStatus.notChecked",
} as const;

/**
 * One status per server, the most pressing first: something the user must do
 * (review changed tools, connect, add a key) before something that went wrong
 * on its own, before "all good".
 */
export function serverStatus(server: McpServer): McpServerStatus {
  const chip = (word: keyof typeof MCP_STATUS_WORDS, tone: McpServerStatus["tone"]): McpServerStatus => ({
    label: i18n.t(MCP_STATUS_WORDS[word]),
    tone,
  });
  if (!server.enabled) return chip("off", "neutral");
  if (server.pendingToolChange || server.health === "changed") return chip("toolsChanged", "attention");
  if (server.oauth?.state === "reconnect_needed") return chip("reconnectNeeded", "attention");
  if (server.oauth?.state === "connect_needed") return chip("connectNeeded", "attention");
  if (server.secret?.state === "missing") return chip("keyNeeded", "attention");
  if (server.health === "blocked") return chip("addressBlocked", "error");
  if (server.health === "unreachable") return chip("unreachable", "error");
  if (server.health === "auth_required") return chip("signInFailed", "error");
  if (server.oauth?.state === "connected") return chip("connected", "ok");
  if (server.health === "ok") return chip("ready", "ok");
  return chip("notChecked", "neutral");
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
