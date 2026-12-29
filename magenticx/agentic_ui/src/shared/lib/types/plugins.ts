// ------------------------------------------------------
// Plugins (plans 39 and 46)
// ------------------------------------------------------
// The MCP shapes the app works with, in camelCase. The wire contracts are the
// Zod schemas in `../schemas` (snake_case); `api/plugins.ts` maps one onto the
// other. No type here ever holds a secret value: a saved key is at most a
// 4-character hint. The values a user types live only in a form's state and
// in the body of the one request that sends them.
import type { MCP_CATALOGUE_CATEGORIES, MCP_TEST_ERROR_CODES } from "../schemas";

/** Where a server came from: a catalogue vendor, or the user's own URL. Every server is one the user added. */
type McpServerKind = "catalogue" | "remote";

/** How a server signs in, as the bridge derived it from what the user gave. */
type McpAuthType = "none" | "token" | "header" | "oauth";

type McpTransport = "streamable_http" | "sse";

/** The bridge's last word on a server: tested fine, needs a sign-in, out of reach, refused, or its tools changed. */
type McpHealth = "unknown" | "ok" | "auth_required" | "unreachable" | "blocked" | "changed";

type McpOAuthState = "connected" | "connect_needed" | "reconnect_needed";

/** One tool a server serves, with its access as the server declares it. */
export type McpServerTool = {
  name: string;
  description: string;
  readOnly: boolean;
  destructive: boolean;
  /**
   * Our own rule for a reviewed connector's tool: it runs without asking, asks
   * by the approval mode, or always asks. Null where nobody reviewed it.
   */
  rule?: McpToolRule | null;
};

export type McpToolRule = "read" | "write" | "guarded";

/** What an account may be used for, where a connector offers the choice (plan 53). */
export type ConnectorAccess = "read" | "write";

/**
 * A server's saved key (token or custom header value). Never the value: a
 * hint ("ends in abcd"), dates and today's uses, and those only while the
 * fresh-sign-in window is open.
 */
export type McpSecretInfo = {
  state: "saved" | "missing";
  hint: string | null;
  createdAt: string | null;
  lastUsedAt: string | null;
  usesToday: number | null;
};

/**
 * How a catalogue server takes the user's own key (never the key): the header
 * it goes in (null = `Authorization: Bearer`), whether the server also runs
 * without one at the vendor's free limits, and the vendor's page for a key.
 */
export type McpKeyInfo = { header: string | null; optional: boolean; url: string | null };

/** What changed in a server's tools since the user last approved them (the rug-pull check). */
export type McpToolChange = { added: string[]; removed: string[]; changed: string[] };

/** One of the user's MCP servers. */
export type McpServer = {
  id: string;
  kind: McpServerKind;
  catalogueId: string | null;
  name: string;
  url: string | null;
  transport: McpTransport | null;
  authType: McpAuthType;
  /** The custom header's name (`X-Api-Key`), when the key goes in one. */
  authHeader: string | null;
  enabled: boolean;
  trusted: boolean;
  /**
   * A web search server: only such servers' results get source citations.
   * A catalogue server's comes from its entry (read-only); a custom server's is the user's.
   */
  webSearch: boolean;
  health: McpHealth;
  lastCheckedAt: string | null;
  lastErrorCode: string | null;
  tools: McpServerTool[];
  secret: McpSecretInfo | null;
  /** The sign-in; `account` is who signed in and `access` what they allowed, when known. */
  oauth: { state: McpOAuthState; account?: string | null; access?: ConnectorAccess | null } | null;
  pendingToolChange: McpToolChange | null;
  /** A catalogue server that takes the user's key (even while it runs keyless); null otherwise. */
  key: McpKeyInfo | null;
  /** The site whose icon is the server's logo, or null (its initial stands in). */
  logoHost: string | null;
  /** The tools switched off for every agent (plan 51), by the server's own names. */
  disabledTools: string[];
  /** How long the last good test took, in ms; null until one is measured. */
  lastLatencyMs: number | null;
  /** Only on the answer to a replace: what happened to the server added by URL. */
  replaced?: McpReplaced | null;
};

/** The catalogue filter's kinds: what a server is for (docs, search, dev, image, …). */
export type McpCatalogueCategory = (typeof MCP_CATALOGUE_CATEGORIES)[number];

/** A server the catalogue offers: a vendor's official remote server. */
export type McpCatalogueEntry = {
  id: string;
  kind: "vendor_remote";
  name: string;
  description: string;
  /** A same-origin logo path, or null (the MCP mark stands in). */
  logo: string | null;
  url: string | null;
  authType: "none" | "token" | "oauth";
  toolsHint: string[];
  /** A web search server: its results get source citations (set by the platform). */
  webSearch: boolean;
  /** How it takes the user's key, when it takes one. */
  key: McpKeyInfo | null;
  /** The vendor's site, whose icon is the logo; null when none is named. */
  logoHost: string | null;
  category: McpCatalogueCategory;
  /** The user already has it (from the catalogue, or a server of theirs at its URL). */
  added: boolean;
  /** The user's server at the entry's address, when added. */
  addedServerId: string | null;
  /** Added because a server the user added by URL lives at its address ("Added by URL"). */
  addedByUrl: boolean;
  /** The tools the server lists before it is added (plan 51); empty when they are not known. */
  toolsPreview: McpServerTool[];
  /** The access levels a connector offers; empty for every other server. */
  accessLevels: ConnectorAccess[];
  /** Changing the access is a new sign-in (the provider grants it); else only we keep to it. */
  accessBySignIn: boolean;
  /** We reviewed its tools: our rules say which run, which ask and which always ask. */
  reviewed: boolean;
  /** The provider's page where the user picks the repositories it may reach (GitHub); null elsewhere. */
  repositoriesUrl: string | null;
  /** Disconnecting cancels the access at the provider too; Microsoft gives apps no way to. */
  endsAtProvider: boolean;
  /** False while it can't be connected on this installation (its app at the provider is not set up). */
  available: boolean;
};

/**
 * The bridge's `409 mcp_server_duplicate`: the user already has this server
 * (same scheme, host and path). `catalogueId` names the catalogue entry at
 * that address, so a server added by URL can be replaced with it.
 */
export type McpDuplicate = {
  message: string;
  existingServerId: string;
  existingKind: "catalogue" | "remote";
  name: string;
  catalogueId: string | null;
};

/** What a replace did with the server added by URL it removed. */
type McpReplaced = {
  serverId: string;
  /** Its key now belongs to the catalogue server. */
  keyCarried: boolean;
  /** Its key could not be moved: the user enters it again. */
  keyRequired: boolean;
};

/** One thing the agents did with a connector, in one answer or background task. */
export type ConnectorActivityItem = {
  id: string;
  /** The server's own name of the tool. */
  tool: string;
  calls: number;
  errors: number;
  at: string;
  /** Both null for a private chat. */
  conversationId: string | null;
  conversationTitle: string | null;
};

export type McpServersResponse = {
  servers: McpServer[];
  catalogue: McpCatalogueEntry[];
  /** The fresh-sign-in window is open: hints and dates are shown, secrets can be written. */
  secretsWindow: boolean;
};

/** A custom server's own key header (for servers that do not take a Bearer token). */
export type McpCustomHeader = { name: string; value: string };

/**
 * Add a server: a catalogue pick (its key, if it takes one, is saved after
 * with an update), or a custom server with the Claude API's fields.
 */
export type McpAddServerBody =
  | {
      catalogueId: string;
      /** A server added by URL at the entry's address, replaced by it (key, trust and tool choices move). */
      replaceServerId?: string;
    }
  | {
      name: string;
      url: string;
      authorizationToken?: string;
      customHeader?: McpCustomHeader;
      /** "Searches the web": its results get source citations. */
      webSearch?: boolean;
    };

/** Change a server. A secret field left out is kept; `null` clears it. */
export type McpUpdateServerBody = {
  name?: string;
  url?: string;
  authorizationToken?: string | null;
  customHeader?: McpCustomHeader | null;
  enabled?: boolean;
  trusted?: boolean;
  /** A custom server only: a catalogue server's flag is its entry's. */
  webSearch?: boolean;
  acceptToolChange?: true;
  /** The tools to switch off for every agent (the whole list; empty = all on). */
  disabledTools?: string[];
  /** A connector only, and only where changing it takes no sign-in. */
  access?: ConnectorAccess;
};

/** Why a connection test failed (the bridge's typed reasons; the page words each one). */
export type McpTestErrorCode = (typeof MCP_TEST_ERROR_CODES)[number];

/** A connection test's answer: the tools found, or why it failed. */
export type McpTestResult = {
  ok: boolean;
  errorCode: McpTestErrorCode | null;
  transport: McpTransport | null;
  tools: McpServerTool[];
  /** How long the probe took, in ms. */
  latencyMs: number | null;
  /** An unsaved test sent with no credential: how the server signs in (null = could not tell). */
  authHint: McpAuthHint | null;
};

/** How a server at a URL signs in, as a credential-less probe found it. */
export type McpAuthHint = "none" | "oauth" | "key";

/** One `${VARIABLE}` of the `mcp.json` view and whether its value is saved. */
type McpConfigVariable = {
  name: string;
  serverId: string;
  state: "saved" | "missing";
  hint: string | null;
  lastUsedAt: string | null;
};

/** The user's servers as the universal `mcp.json` (keys as `${VARIABLE}`, never values). */
export type McpConfigView = { json: string; variables: McpConfigVariable[] };

export type McpConfigChange = {
  server: string;
  action: "add" | "change" | "remove";
  notes: string[];
};

/** The review of an edited `mcp.json`: what would change, what is wrong, what is still needed. */
export type McpConfigPreview = {
  changes: McpConfigChange[];
  errors: { line: number | null; message: string }[];
  needsVariables: string[];
  needsStepUp: boolean;
};

/** What a saved key field does on Save: keep the saved value, replace it, or clear it. */
export type McpSecretAction = "keep" | "replace" | "clear";

/** The server form's connection test: not run, running, answered, or the request failed. */
export type McpFormTest =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; result: McpTestResult }
  | { status: "failed"; message: string };

/** An OAuth connection to start: a saved server, or a new one to add first (same click). */
export type McpConnectRequest = { server?: McpServer; add?: () => Promise<McpServer>; access?: ConnectorAccess };

/** The JSON editor's verdict on its text: JSON, or where and why it is not. */
export type McpJsonCheck =
  | { ok: true }
  | { ok: false; message: string; line: number | null; column: number | null };

/** The `mcp.json` view's step: reading, editing, or reviewing an edit. */
export type McpJsonMode = "view" | "edit" | "review";

/** The Plugins page's two tabs (`?kind=`). */
export type PluginsKind = "connector" | "skill";

/** The way in to a connector: nothing, an API key, or a sign-in with the user's own account. */
export type PluginsNeed = "free" | "key" | "sign_in";

/** A Browse category of connectors; the fifteen catalogue categories fold into these six. */
export type ConnectorGroup = "mail" | "work" | "dev" | "data" | "creative" | "business";

/**
 * A Skills-tab category. The agents service decides which one a skill is in
 * (`harness/skill_registry/sections.py`); "new" is a featured shelf on top.
 */
export type SkillSection = "new" | "developer" | "ai" | "business" | "productivity" | "documents" | "security";

/** The list a "See all" opened (`?section=`): what the user has ("yours"), or one Browse category of the tab. */
export type PluginsSection = "yours" | "popular" | ConnectorGroup | SkillSection;

/**
 * Why an added server needs the user ("N need you"): a tool
 * change to review, a sign-in or key, an address refused, or never tested.
 */
export type McpAttention = "review" | "sign_in" | "blocked" | "untested";
