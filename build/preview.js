"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.preview = preview;
const index_js_1 = require("@modelcontextprotocol/sdk/client/index.js");
const inMemory_js_1 = require("@modelcontextprotocol/sdk/inMemory.js");
const server_1 = require("./server");
const size = (value) => Buffer.byteLength(JSON.stringify(value));
/** What a client is told and offered with this service config, asked of a server of its own that is closed again. No tool runs. */
async function preview(config) {
    const server = (0, server_1.buildMcpServer)(config);
    const client = new index_js_1.Client({ name: "df-admin-preview", version: "0" });
    const [serverSide, clientSide] = inMemory_js_1.InMemoryTransport.createLinkedPair();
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
            instructions: { ...(0, server_1.instructionParts)(config), sent, bytes: Buffer.byteLength(sent) },
        };
    }
    finally {
        await client.close().catch(() => undefined);
        await server.close().catch(() => undefined);
    }
}
//# sourceMappingURL=preview.js.map