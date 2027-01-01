import { McpServer, type RegisteredTool, type ToolCallback } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ZodRawShape } from "zod";

/**
 * MCP tool annotations (readOnlyHint, destructiveHint, idempotentHint,
 * openWorldHint) derived from the tool name. Clients use them to decide what
 * needs confirmation, and tool-quality scorers treat a missing set as the
 * description having to carry the whole behavioral disclosure. Every tool here
 * talks to the DreamFactory instance only, so openWorldHint is always false.
 */
const EXPLICIT_ANNOTATIONS: Record<string, ToolAnnotations> = {
  // Any verb on any system/user endpoint: the effect depends on the call.
  call_system_api: { readOnlyHint: false, openWorldHint: false },
  get_access_audit: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  look_at_data: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // A draft is kept in this server's memory for a while; DreamFactory is not changed by it.
  draft_access: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // Can narrow a caller that is there, but only as its draft said, and undo takes it back. A second call does nothing.
  make_live: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  // Its calls read, or are refused, or have no row to write.
  try_access: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  undo: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
};

export function annotationsFor(name: string): ToolAnnotations {
  const explicit = EXPLICIT_ANNOTATIONS[name];
  if (explicit) return explicit;
  if (/^(list|get)_/.test(name)) {
    return { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
  }
  if (name.startsWith("delete_")) {
    return { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
  }
  if (name.startsWith("update_")) {
    // A patch can replace an access list or break a connector's config.
    return { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false };
  }
  if (name.startsWith("create_")) {
    return { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };
  }
  return { readOnlyHint: false, openWorldHint: false };
}

/** Options threaded through every registerXxxTools call. */
export interface RegisterToolOptions {
  /** Tool names that must not be registered on this server instance. */
  disabled?: Set<string>;
  /** The service setting `drafts_only`: a person makes drafts live, so make_live is not offered. */
  draftsOnly?: boolean;
}

/** Whether a setting of the service config is on, in any form it is sent in. */
export const isOn = (value: unknown): boolean => /^(true|1|yes|on)$/i.test(String(value ?? ""));
/** The same for one that is on unless it is switched off. */
export const isOff = (value: unknown): boolean => /^(false|0|no|off)$/i.test(String(value ?? ""));

/**
 * Register a tool unless its name is in `opts.disabled`.
 * Thin wrapper over `server.tool(name, description, schema, annotations, handler)`
 * so the per-service `disabled_tools` config can be honoured, and every tool
 * carries annotations, without touching every tool body. Returns the tool, or
 * null when it was not registered. `loose`: arguments the schema does not name reach the
 * handler, which can take them for what they mean or say that it does not know them.
 */
export function defineTool<Args extends ZodRawShape>(
  server: McpServer,
  opts: RegisterToolOptions | undefined,
  name: string,
  description: string,
  schema: Args,
  handler: ToolCallback<Args>,
  how: { loose?: boolean } = {},
): RegisteredTool | null {
  if (opts?.disabled?.has(name)) return null;
  const tool = server.tool(name, description, schema, annotationsFor(name), handler);
  if (how.loose) tool.inputSchema = tool.inputSchema?.passthrough();
  return tool;
}
