import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { buildMcpServer, instructionParts, type InstructionParts } from "./server";
import type { McpServiceConfig } from "./types";

export interface PreviewTool {
  name: string;
  title?: string;
  description?: string;
  /** The argument schema as tools/list sends it. */
  inputSchema: unknown;
  /** Serialized size of the whole entry in tools/list. */
  bytes: number;
  /** Estimate at 4 bytes a token. */
  tokens: number;
}

export interface Preview {
  tools: PreviewTool[];
  count: number;
  /** Serialized size of tools/list. */
  bytes: number;
  /** In parts, and `sent` as a whole with its size in UTF-8. */
  instructions: InstructionParts & { sent: string; bytes: number };
}

const size = (value: unknown): number => Buffer.byteLength(JSON.stringify(value));

/** What a client is told and offered with this service config, asked of a server of its own that is closed again. No tool runs. */
export async function preview(config?: McpServiceConfig | null): Promise<Preview> {
  const server = buildMcpServer(config);
  const client = new Client({ name: "df-admin-preview", version: "0" });
  const [serverSide, clientSide] = InMemoryTransport.createLinkedPair();
  try {
    await server.connect(serverSide);
    await client.connect(clientSide);
    const { tools } = await client.listTools();
    const sent = client.getInstructions() ?? "";
    return {
      tools: tools.map((tool) => ({
        name: tool.name,
        title: tool.title,
        description: tool.description,
        inputSchema: tool.inputSchema,
        bytes: size(tool),
        tokens: Math.round(size(tool) / 4),
      })),
      count: tools.length,
      bytes: size({ tools }),
      instructions: { ...instructionParts(config), sent, bytes: Buffer.byteLength(sent) },
    };
  } finally {
    await client.close().catch(() => undefined);
    await server.close().catch(() => undefined);
  }
}
