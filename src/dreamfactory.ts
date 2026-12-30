import { maskSecrets, stripMaskedSecrets, unwritableMaskPaths } from "./redact";
import type {
  AuthContext,
  DreamFactoryFetchOptions,
  DreamFactoryResult,
  ToolTextResponse,
} from "./types";

/**
 * Resolved DreamFactory base URL. Trimmed of any trailing slash. Defaults to
 * DreamFactory on the same host; the Docker image sets http://web/api/v2.
 */
export function getBaseUrl(): string {
  const raw = process.env.DREAMFACTORY_URL || "http://127.0.0.1/api/v2";
  return raw.replace(/\/+$/, "");
}

/**
 * Per-MCP-session auth registry.
 *
 * The MCP SDK passes a `sessionId` to tool handlers (the StreamableHTTPServerTransport
 * generates one on `initialize`). We map that sessionId to the DreamFactory session
 * token we extracted from the corresponding HTTP request's headers in index.ts.
 *
 * NB: this is in-memory; restart drops sessions, which is fine — MCP clients re-init.
 */
const authBySession = new Map<string, AuthContext>();

export function setAuthForSession(sessionId: string, ctx: AuthContext): void {
  authBySession.set(sessionId, ctx);
}

export function clearAuthForSession(sessionId: string): void {
  authBySession.delete(sessionId);
}

export function getAuthForSession(sessionId: string | undefined): AuthContext | undefined {
  const auth = sessionId ? authBySession.get(sessionId) : undefined;
  return auth && { ...auth, session: sessionId };
}

/** Number of sessions currently holding an auth context (for /health). */
export function countAuthSessions(): number {
  return authBySession.size;
}

/**
 * Build a query string from an object, skipping undefined values.
 */
function buildQuery(query?: Record<string, string | number | boolean | undefined>): string {
  if (!query) return "";
  const parts: string[] = [];
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? `?${parts.join("&")}` : "";
}

/** What a session with `drafts_only` may send besides reading: these look at a draft or keep it, and change nothing. */
const PREPARES = /^system\/rule_draft\/(check|keep)$/;

export const DRAFTS_ONLY =
  "Nothing was changed: on this connection an AI client may look and prepare, and a person makes the changes in the DreamFactory interface. " +
  "Access for a key or an AI agent can be prepared: draft_access gives the address where a person makes it live.";

/** Names of the columns DreamFactory did not give out as they are stored, from its response header. */
function maskedFieldsOf(res: { headers: { get(name: string): string | null } }): string[] {
  return (res.headers.get("x-dreamfactory-masked-fields") ?? "").split(",").map((one) => one.trim()).filter(Boolean);
}

/** Columns a condition was not used on, because their values are covered for this sign-in: it finds no row then. */
function rewrittenOf(res: { headers: { get(name: string): string | null } }): string[] {
  return (res.headers.get("x-dreamfactory-masking-rewrites") ?? "")
    .split(",")
    .map((one) => /^\s*filter:(.+?)\s*$/.exec(one)?.[1] ?? "")
    .filter(Boolean);
}

/** True when both URLs parse and share scheme, host and port. */
export function sameOrigin(a: string, b: string | undefined): boolean {
  if (!b) return false;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}

/** The trace id of the client's request. The mark of an internal call and the client's name go to the session's own server only. */
function traceHeaders(url: string, auth: AuthContext): Record<string, string> {
  if (!auth.traceId) return {};
  const headers: Record<string, string> = { "X-DreamFactory-Trace-Id": auth.traceId };
  if (auth.hop && sameOrigin(url, auth.baseUrl)) {
    headers["X-DreamFactory-Hop"] = auth.hop;
    if (auth.clientName) headers["X-Mcp-Client-Name"] = auth.clientName;
  }
  return headers;
}

/**
 * Centralised HTTP client for DreamFactory.
 *
 * - Injects X-DreamFactory-Session-Token from the supplied AuthContext.
 * - Forwards X-DreamFactory-API-Key / X-DreamFactory-Trace-Id when bound. X-DreamFactory-Hop and the client's name, by
 *   which the change log says that an AI client made a change, go only to the origin of the session's base URL
 *   (X-Mcp-Base-Url).
 * - With `drafts_only` refuses everything but reading and preparing a draft, for every tool in one place.
 * - Uses the per-session base URL (X-Mcp-Base-Url) when present, else DREAMFACTORY_URL.
 * - Sets Accept: application/json (and Content-Type when a body is present).
 * - Drops masked secrets ("**********") from the body so they never overwrite real ones, and
 *   refuses a body with a mask that can't be dropped (inside a list or nested value, or part
 *   of a longer string), which DreamFactory would store as the value.
 * - Never logs the session token.
 * - Returns a uniform { ok, status, data | error } envelope.
 */
export async function dreamFactoryFetch(
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
  path: string,
  opts: DreamFactoryFetchOptions = {},
): Promise<DreamFactoryResult> {
  const auth = opts.auth;
  if (!auth?.sessionToken) {
    return {
      ok: false,
      status: 401,
      error:
        "authentication required: no DreamFactory session token bound to this MCP session. " +
        "Send X-DreamFactory-Session-Token (or Authorization: Bearer ...) on the MCP HTTP request.",
    };
  }

  // Strip leading slash from path so caller can write "system/service" or "/system/service".
  const cleanPath = path.replace(/^\/+/, "");
  if (auth.draftsOnly && method !== "GET" && !PREPARES.test(cleanPath)) {
    return { ok: false, status: 403, error: DRAFTS_ONLY };
  }

  if (opts.body !== undefined && opts.body !== null) {
    const unwritable = unwritableMaskPaths(opts.body);
    if (unwritable.length > 0) {
      const shown = unwritable.slice(0, 5).join(", ") + (unwritable.length > 5 ? ", ..." : "");
      return {
        ok: false,
        status: 400,
        error:
          `refusing to write masked secret(s) at ${shown}: DreamFactory stores lists and nested values such as ` +
          'RWS headers, parameters and options as a whole, so "**********" would be saved as the value. Send the ' +
          "real values, or leave that field out of the request to keep the stored one.",
      };
    }
  }

  const base = (auth.baseUrl && auth.baseUrl.replace(/\/+$/, "")) || getBaseUrl();
  const url = `${base}/${cleanPath}${buildQuery(opts.query)}`;

  const headers: Record<string, string> = {
    Accept: "application/json",
    "X-DreamFactory-Session-Token": auth.sessionToken,
    ...traceHeaders(url, auth),
  };
  if (auth.apiKey) headers["X-DreamFactory-API-Key"] = auth.apiKey;

  let bodyInit: string | undefined;
  if (opts.body !== undefined && opts.body !== null) {
    headers["Content-Type"] = "application/json";
    bodyInit = JSON.stringify(stripMaskedSecrets(opts.body));
  }

  try {
    const res = await fetch(url, { method, headers, body: bodyInit });
    const text = await res.text();
    let parsed: unknown = undefined;
    if (text.length > 0) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = text;
      }
    }

    // The session's manifest travels with the result so toToolResponse can mask with it.
    const manifest = auth.secretFields ? { secretFields: auth.secretFields } : {};

    if (!res.ok) {
      // DreamFactory error shape: { error: { code, message, context? } }
      let message = `HTTP ${res.status} ${res.statusText}`;
      if (parsed && typeof parsed === "object" && parsed !== null) {
        const errObj = (parsed as { error?: unknown }).error;
        if (errObj && typeof errObj === "object") {
          const msg = (errObj as { message?: unknown }).message;
          if (typeof msg === "string" && msg.length > 0) message = msg;
        } else if (typeof (parsed as { message?: unknown }).message === "string") {
          message = (parsed as { message: string }).message;
        }
      }
      return { ok: false, status: res.status, error: message, details: parsed, ...manifest };
    }

    const maskedFields = maskedFieldsOf(res);
    const rewritten = rewrittenOf(res);
    return { ok: true, status: res.status, data: parsed, ...manifest, ...(maskedFields.length ? { maskedFields } : {}), ...(rewritten.length ? { rewritten } : {}) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // Never include headers or tokens in the error.
    return {
      ok: false,
      status: 0,
      error: `network error contacting DreamFactory at ${base}: ${message}`,
    };
  }
}

export interface KeyCall {
  /** 0: no answer. */
  status: number;
  data: unknown;
  maskedFields: string[];
  /** Conditions the server left out of the call because their column is covered, such as "filter:tax_id". */
  rewrites?: string[];
  /** Mcp-Session-Id of the answer. */
  session?: string;
}

/**
 * A call as the client with `key` makes it: with the key and without the session of the person who is signed in. The key
 * is sent to the same DreamFactory only and is in no answer. `agent`: as a step of an AI session, which
 * DreamFactory may answer with more columns covered than the calls of an app.
 */
export async function callWithKey(
  auth: AuthContext | undefined,
  key: string,
  method: "GET" | "POST" | "PATCH" | "DELETE",
  path: string,
  opts: { agent?: boolean; query?: Record<string, string | number | boolean>; body?: unknown; headers?: Record<string, string> } = {},
): Promise<KeyCall> {
  const base = (auth?.baseUrl && auth.baseUrl.replace(/\/+$/, "")) || getBaseUrl();
  const url = new URL(`${base}/${path}`);
  if (url.origin !== new URL(base).origin) return { status: 0, data: null, maskedFields: [] };
  try {
    const res = await fetch(`${url.href}${buildQuery(opts.query)}`, {
      method,
      headers: {
        Accept: "application/json",
        "X-DreamFactory-API-Key": key,
        ...(opts.agent && auth?.traceId ? { "X-DreamFactory-Trace-Id": auth.traceId } : {}),
        ...(opts.body === undefined ? {} : { "Content-Type": "application/json" }),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      signal: AbortSignal.timeout(20_000),
    });
    return {
      status: res.status,
      data: parsedBody(await res.text()),
      maskedFields: maskedFieldsOf(res),
      rewrites: (res.headers.get("x-dreamfactory-masking-rewrites") ?? "").split(",").map((one) => one.trim()).filter(Boolean),
      session: res.headers.get("mcp-session-id") ?? undefined,
    };
  } catch {
    return { status: 0, data: null, maskedFields: [] };
  }
}

/** JSON, or the last message of an event stream. */
function parsedBody(text: string): unknown {
  const events = text.split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
  for (const one of [text, events[events.length - 1] ?? ""]) {
    try {
      return JSON.parse(one);
    } catch {
      /* the next one */
    }
  }
  return null;
}

/**
 * Convert a DreamFactoryResult into the MCP tool text response shape.
 * Caller should pass a label that describes the operation for error context.
 * Every tool response passes through here, so secret masking (src/redact.ts)
 * is applied centrally, with the session's secret-field manifest when it has
 * one. API-key hints stay with the tools that return apps; create_app passes
 * `keepApiKeys` so the key it just minted reaches the caller.
 */
export function toToolResponse(
  label: string,
  result: DreamFactoryResult,
  options: { keepApiKeys?: boolean; unmasked?: boolean } = {},
): ToolTextResponse {
  const mask = { manifest: result.secretFields, keepApiKeys: options.keepApiKeys };
  // `unmasked`: service type metadata, which has no instance values to protect.
  const redact = (value: unknown) => (options.unmasked ? value : maskSecrets(value, process.env, mask));
  if (result.ok) {
    return {
      content: [{ type: "text", text: JSON.stringify(redact(result.data), null, 2) }],
    };
  }
  const payload: Record<string, unknown> = {
    error: result.error,
    status: result.status,
    operation: label,
  };
  if (result.details !== undefined) payload.details = redact(result.details);
  return {
    content: [{ type: "text", text: JSON.stringify(payload, null, 2) }],
    isError: true,
  };
}
