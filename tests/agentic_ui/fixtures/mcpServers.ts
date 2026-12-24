import type {
  McpCatalogueEntry,
  McpServer,
  McpServersResponse,
  McpServerTool,
} from "@/shared/lib/types";

/**
 * Plugins MCP servers (plans 46 and 51) test data, in the app's camelCase shapes
 * (what `shared/lib/api` hands the UI). The API module is mocked in the UI
 * tests, so these are what the mocked calls resolve with.
 */

export const tool = (name: string, over: Partial<McpServerTool> = {}): McpServerTool => ({
  name,
  description: `${name} does a thing. And more.`,
  readOnly: true,
  destructive: false,
  ...over,
});

export const server = (over: Partial<McpServer> & { id: string }): McpServer => ({
  kind: "remote",
  catalogueId: null,
  name: over.id,
  url: `https://${over.id}.example.com/mcp`,
  transport: "streamable_http",
  authType: "none",
  authHeader: null,
  enabled: true,
  trusted: false,
  webSearch: false,
  health: "ok",
  lastCheckedAt: null,
  lastErrorCode: null,
  tools: [],
  secret: null,
  oauth: null,
  pendingToolChange: null,
  key: null,
  logoHost: null,
  disabledTools: [],
  lastLatencyMs: null,
  ...over,
});

/** A web search server the user added as a custom server, with their own key. */
export const tavily = (over: Partial<McpServer> = {}): McpServer =>
  server({
    id: "r-tavily",
    name: "Tavily",
    url: "https://mcp.tavily.com/mcp",
    authType: "token",
    secret: { state: "saved", hint: null, createdAt: null, lastUsedAt: null, usesToday: null },
    trusted: true,
    webSearch: true,
    tools: [
      tool("search", { description: "Search the web. Returns ten results." }),
      tool("extract", { description: "Read a page." }),
    ],
    ...over,
  });

export const myTools = (over: Partial<McpServer> = {}): McpServer =>
  server({
    id: "r-my-tools",
    name: "My tools",
    url: "https://tools.example.com/mcp",
    authType: "token",
    secret: { state: "saved", hint: null, createdAt: null, lastUsedAt: null, usesToday: null },
    tools: [tool("lookup"), tool("delete_all", { readOnly: false, destructive: true })],
    ...over,
  });

export const notion = (over: Partial<McpServer> = {}): McpServer =>
  server({
    id: "notion",
    kind: "catalogue",
    catalogueId: "notion",
    name: "Notion",
    url: "https://mcp.notion.com/mcp",
    authType: "oauth",
    trusted: true,
    health: "auth_required",
    oauth: { state: "connect_needed" },
    ...over,
  });

export const catalogueEntry = (over: Partial<McpCatalogueEntry> & { id: string }): McpCatalogueEntry => ({
  kind: "vendor_remote",
  name: over.id,
  description: `${over.id} tools`,
  logo: null,
  url: `https://mcp.${over.id}.com/mcp`,
  authType: "none",
  toolsHint: [],
  webSearch: false,
  key: null,
  logoHost: null,
  category: "dev",
  added: false,
  addedServerId: null,
  addedByUrl: false,
  toolsPreview: [],
  accessLevels: [],
  accessBySignIn: false,
  available: true,
  ...over,
});

export const mcpList = (over: Partial<McpServersResponse> = {}): McpServersResponse => ({
  servers: [tavily(), myTools(), notion()],
  catalogue: [
    // Signed in to with an account: connectors (plan 53), never listed as MCP servers.
    catalogueEntry({ id: "notion", name: "Notion", authType: "oauth", added: true, category: "productivity" }),
    catalogueEntry({ id: "stripe", name: "Stripe", authType: "oauth", description: "Payments", category: "finance" }),
    catalogueEntry({ id: "github", name: "GitHub", authType: "token", description: "Repos, issues and pull requests" }),
    catalogueEntry({ id: "linear", name: "Linear", authType: "token", description: "Issues and projects" }),
    catalogueEntry({ id: "weather", name: "Weather", authType: "none", description: "Forecasts" }),
  ],
  secretsWindow: false,
  ...over,
});
