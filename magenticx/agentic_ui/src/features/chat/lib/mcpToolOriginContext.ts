/**
 * Names the MCP server behind a tool step in the chain of thought, so a step
 * from an MCP server shows the MCP mark and a "Server · Tool" title instead of
 * a wrench and the raw model-facing name (`tavily__tavily_search`).
 *
 * A context, like `canvasOpener`: the chat page and the builder's Try it panel
 * provide it from the user's server list (`useMcpToolOrigins`); a public share
 * page provides nothing, and its steps keep the generic look.
 */
import { createContext, useContext } from "react";

import type { McpToolOriginOf } from "./mcpToolDirectory";

export const McpToolOriginContext = createContext<McpToolOriginOf | null>(null);

/** The lookup for this conversation, or null where there is no server list. */
export function useMcpToolOriginOf(): McpToolOriginOf | null {
  return useContext(McpToolOriginContext);
}
