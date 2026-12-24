import { i18n } from "@/shared/lib/i18n";
import type { ConnectorAccess, McpServer, McpServerTool, McpToolRule } from "@/shared/lib/types";
import { changesData } from "./mcpServers";

/** What a connected account may do, and which tools that covers (plan 53), in the words both the page and the dialog use. */

/** "Read only" or "Read & write". */
export const accessLabel = (access: ConnectorAccess): string => i18n.t(`plugins:connectors.access.${access}`);

/** "maria@example.com · Read only"; `state` ("Connected") stands in for an account the provider does not name. */
export const accountLabel = (server: McpServer, state: string): string =>
  [server.oauth?.account || state, server.oauth?.access ? accessLabel(server.oauth.access) : null].filter(Boolean).join(" · ");

/** How a tool is treated: our rule where we reviewed it, else what its server says it does. */
export const ruleOf = (tool: McpServerTool): McpToolRule => tool.rule ?? (changesData(tool) ? "write" : "read");

/** The tools an access level covers: read only leaves out everything that changes something. */
export const toolsFor = (tools: readonly McpServerTool[], access: ConnectorAccess | null): McpServerTool[] =>
  access === "read" ? tools.filter((tool) => ruleOf(tool) === "read") : [...tools];

/** The tools in the order they are shown: what only reads, what changes, what always asks. Empty groups drop out. */
export const toolGroups = (tools: readonly McpServerTool[]): { rule: McpToolRule; tools: McpServerTool[] }[] =>
  (["read", "write", "guarded"] as const)
    .map((rule) => ({ rule, tools: tools.filter((tool) => ruleOf(tool) === rule) }))
    .filter((group) => group.tools.length > 0);
