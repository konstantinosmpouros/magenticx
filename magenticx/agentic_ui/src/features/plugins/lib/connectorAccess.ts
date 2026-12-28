import { i18n } from "@/shared/lib/i18n";
import { serverHost, serverStatus } from "@/shared/lib/mcpStatus";
import type { ConnectorAccess, McpServer, McpServerTool, McpToolRule } from "@/shared/lib/types";
import { attentionLine, changesData, serverAttention } from "./mcpServers";

/** What a connected account may do, and which tools that covers (plan 53), in the words both the page and the dialog use. */

/** "Read only" or "Read & write". */
export const accessLabel = (access: ConnectorAccess): string => i18n.t(`plugins:connectors.access.${access}`);

/** "maria@example.com · Read only"; `state` ("Connected") stands in for an account the provider does not name. */
export const accountLabel = (server: McpServer, state: string): string =>
  [server.oauth?.account || state, server.oauth?.access ? accessLabel(server.oauth.access) : null].filter(Boolean).join(" · ");

/**
 * What a connector's row and page say under its name: what it needs from the
 * user, that it is off, or how it is let in — whose account and what it may
 * do, a key, nothing, or the address of one the user added themselves.
 */
export const connectorLine = (server: McpServer): { text: string; tone?: "text-warning" | "text-destructive" } => {
  if (!server.enabled) return { text: serverStatus(server).label };
  const attention = serverAttention(server);
  if (attention) return { text: attentionLine(server, attention), tone: "text-warning" };
  const status = serverStatus(server);
  if (status.tone === "error") return { text: status.label, tone: "text-destructive" };
  if (server.kind === "remote") {
    return { text: [i18n.t("plugins:yours.addedByYou"), serverHost(server.url)].filter(Boolean).join(" · ") };
  }
  if (server.oauth) return { text: accountLabel(server, i18n.t("plugins:yours.account")) };
  return { text: i18n.t(server.secret ? "plugins:yours.key" : "plugins:yours.nothing") };
};

/** How a tool is treated: our rule where we reviewed it, else what its server says it does. */
const ruleOf = (tool: McpServerTool): McpToolRule => tool.rule ?? (changesData(tool) ? "write" : "read");

/** The tools an access level covers: read only leaves out everything that changes something. */
export const toolsFor = (tools: readonly McpServerTool[], access: ConnectorAccess | null): McpServerTool[] =>
  access === "read" ? tools.filter((tool) => ruleOf(tool) === "read") : [...tools];

/** The tools in the order they are shown: what only reads, what changes, what always asks. Empty groups drop out. */
export const toolGroups = (tools: readonly McpServerTool[]): { rule: McpToolRule; tools: McpServerTool[] }[] =>
  (["read", "write", "guarded"] as const)
    .map((rule) => ({ rule, tools: tools.filter((tool) => ruleOf(tool) === rule) }))
    .filter((group) => group.tools.length > 0);
