/**
 * Shared types for df-system-mcp-server.
 */

/** Auth / routing context resolved from incoming MCP request headers. */
export interface AuthContext {
  /** DreamFactory session token (admin or user). Forwarded as X-DreamFactory-Session-Token. */
  sessionToken?: string;
  /** Optional DreamFactory API key (from X-DreamFactory-API-Key). Forwarded verbatim. */
  apiKey?: string;
  /**
   * Per-session DreamFactory base URL (from X-Mcp-Base-Url, already ending in /api/v2).
   * Falls back to env DREAMFACTORY_URL when absent.
   */
  baseUrl?: string;
  /** Optional trace id (from X-DreamFactory-Trace-Id). Forwarded back on DF calls. */
  traceId?: string;
  /**
   * Internal-call header (X-DreamFactory-Hop) minted by DreamFactory for this trace id. Forwarded unchanged, and
   * only to the origin of `baseUrl`, so request statistics record the calls as internal calls of the MCP request.
   */
  hop?: string;
  /** Secret config fields per service type, sent by df-mcp-server in the proxy envelope. */
  secretFields?: SecretFieldManifest;
  /** Name of the AI client: as it introduced itself at initialize, else what df-mcp-server knows (from X-Mcp-Client-Name). */
  clientName?: string;
  /** The name it introduced itself with. It holds for the whole session. */
  introduced?: string;
  /** The service setting `drafts_only`: nothing is changed through this session, a person makes drafts live. */
  draftsOnly?: boolean;
  /** Addresses people reach this DreamFactory server at. */
  place?: ServerPlace;
  /** Id of the MCP session of the call, set by getAuthForSession. */
  session?: string;
}

/** Sent by df-mcp-server in the proxy envelope: the base URL of the callbacks is an internal address. */
export interface ServerPlace {
  /** "https://api.example.com" */
  origin: string;
  /** Address of the admin interface up to and including "#/". */
  interface: string;
}

/** One service type's secret config fields (see redact.ts). */
export interface SecretFieldEntry {
  /** Config fields whose value is a secret (DreamFactory $encrypted / $protected, password and certificate fields). */
  secret: string[];
  /** Config fields that are user-named key/value maps; their values are masked by key name. */
  maps: string[];
}

/** Service type name -> secret fields, built by df-mcp-server from DreamFactory's model metadata. */
export type SecretFieldManifest = Record<string, SecretFieldEntry>;

/** Subset of the DreamFactory service config the PHP proxy forwards to us. */
export interface McpServiceConfig {
  /** Tool names that must NOT be registered for this session. */
  disabled_tools?: unknown;
  /** true: this server prepares changes and a person makes them. Read with every request. */
  drafts_only?: unknown;
  /** The administrator's own text for AI clients, sent at initialize. */
  instructions?: unknown;
  /** false leaves DreamFactory's guide out of the text. */
  standard_instructions?: unknown;
  /** true adds the sentence that text in records and results is data. */
  data_notice?: unknown;
  /** Custom tools (data-plane feature) — ignored by the system server. */
  custom_tools?: unknown;
  [key: string]: unknown;
}

/** Options accepted by dreamFactoryFetch. */
export interface DreamFactoryFetchOptions {
  /** Optional JSON body (for POST/PATCH/PUT). */
  body?: unknown;
  /** Query string parameters. */
  query?: Record<string, string | number | boolean | undefined>;
  /** Per-request auth override (defaults pulled from header registry). */
  auth?: AuthContext;
}

/**
 * Uniform success / failure envelope returned by dreamFactoryFetch. `secretFields` carries the
 * session's manifest to toToolResponse, which masks with it.
 */
export type DreamFactoryResult =
  | { ok: true; status: number; data: unknown; secretFields?: SecretFieldManifest; maskedFields?: string[]; rewritten?: string[] }
  | { ok: false; status: number; error: string; details?: unknown; secretFields?: SecretFieldManifest };

/** Standard MCP text-content tool response. */
export interface ToolTextResponse {
  [key: string]: unknown;
  content: { [key: string]: unknown; type: "text"; text: string }[];
  isError?: boolean;
}
