/**
 * The text a client gets at initialize (facts, notice, own text, guide), and the preview of it and of the tools.
 *
 * Run with: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { preview } from "../src/preview";
import { DATA_NOTICE } from "../src/server";
import { TOOL_NAMES } from "../src/tools";

const PORT = 3797; // off the ports of the other tests
const KEY = "instructions-test-key";

const PLAIN =
  "This server administers DreamFactory, which puts governed REST APIs and MCP servers over databases. To give an app, a partner or an AI assistant access to data, use draft_access and then make_live; look_at_data shows what is there, try_access proves what a caller can do, undo takes a change back. The other tools are for administration beyond that. Tell the user plainly what a tool says is not possible, keep it to one or two sentences, and point to the page of the interface that an answer names.";
const DRAFTS =
  "This server administers DreamFactory, which puts governed REST APIs and MCP servers over databases. To give an app, a partner or an AI assistant access to data, use draft_access, which gives the address of a page where a person looks at the draft and makes it live. On this connection an AI client prepares and changes nothing. look_at_data shows what is there, try_access proves what a caller can do. The other tools are for administration beyond that. Tell the user plainly what a tool says is not possible, keep it to one or two sentences, and point to the page of the interface that an answer names.";

const told = async (config?: Record<string, unknown>) => (await preview(config)).instructions;

test("nothing set: one paragraph of facts and guide", async () => {
  for (const config of [undefined, {}, { instructions: null, standard_instructions: true, data_notice: false }, { instructions: "", data_notice: 0 }]) {
    const i = await told(config);
    assert.equal(i.sent, PLAIN);
    assert.equal(`${i.facts} ${i.guide}`, PLAIN);
    assert.equal(i.notice, DATA_NOTICE, "shown although it is not sent");
  }
  const drafts = await told({ drafts_only: true });
  assert.equal(drafts.sent, DRAFTS);
  assert.match(drafts.facts, /changes nothing\.$/);
});

test("the parts are sent in one order, the own text as it is written", async () => {
  const own = "Write descriptions in German.\n\n- größer: `make_live` only after a word of the user";
  const all = await told({ instructions: own, data_notice: true });
  assert.equal(all.sent, [all.facts, DATA_NOTICE, own, all.guide].join("\n\n"));
  assert.equal(all.bytes, Buffer.byteLength(all.sent));
  const without = await told({ instructions: own, standard_instructions: false, drafts_only: true });
  assert.equal(without.sent, [without.facts, own].join("\n\n"));
  assert.match(without.facts, /changes nothing\.$/, "the setting is told without the guide too");
  assert.match(without.guide, /^look_at_data shows/, "still there to be looked at and copied");
  assert.equal((await told({ standard_instructions: false })).sent, all.facts);
});

test("the preview has the tools as they are offered", async () => {
  const all = await preview({});
  assert.deepEqual(all.tools.map((tool) => tool.name).sort(), [...TOOL_NAMES].sort());
  assert.equal(all.count, TOOL_NAMES.length);
  for (const tool of all.tools) {
    assert.ok(tool.description && (tool.inputSchema as { type: string }).type === "object", tool.name);
    assert.equal(tool.tokens, Math.round(tool.bytes / 4));
  }
  assert.ok(all.bytes > all.tools.reduce((sum, tool) => sum + tool.bytes, 0));
  const less = (await preview({ drafts_only: true, disabled_tools: ["delete_service"] })).tools.map((tool) => tool.name);
  assert.deepEqual(TOOL_NAMES.filter((name) => !less.includes(name)), ["make_live", "delete_service"]);
});

test("POST /mcp/catalog/preview asks for the internal key and shows what a client gets", async (t) => {
  const child = spawn(process.execPath, ["--import", "tsx", new URL("../src/index.ts", import.meta.url).pathname], {
    env: { ...process.env, MCP_SYSTEM_DAEMON_PORT: String(PORT), MCP_SYSTEM_DAEMON_HOST: "127.0.0.1", MCP_INTERNAL_KEY: KEY, DREAMFACTORY_URL: "http://127.0.0.1:2/api/v2" },
    stdio: "ignore",
  });
  t.after(() => child.kill("SIGTERM"));
  for (let i = 0; ; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/health`).then((res) => res.ok, () => false)) break;
    assert.ok(i < 75, "the server did not start");
    await delay(200);
  }
  const post = (path: string, body: unknown, headers: Record<string, string> = { "x-mcp-internal-key": KEY }) =>
    fetch(`http://127.0.0.1:${PORT}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...headers },
      body: JSON.stringify(body),
    });
  const config = { instructions: "Write descriptions in German.", data_notice: true, standard_instructions: false, drafts_only: true };

  assert.equal((await post("/mcp/catalog/preview", { _mcpConfig: config }, {})).status, 403);
  const shown = (await (await post("/mcp/catalog/preview", { _mcpConfig: config })).json()) as Awaited<ReturnType<typeof preview>>;
  assert.ok(!shown.tools.some((tool) => tool.name === "make_live"));

  const payload = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } };
  const text = await (await post("/mcp/admin", { _mcpPayload: payload, _mcpConfig: config })).text();
  const line = text.split("\n").filter((one) => one.startsWith("data:")).pop();
  assert.equal(JSON.parse(line ? line.slice(5) : text).result.instructions, shown.instructions.sent);

  const { active_sessions } = (await (await fetch(`http://127.0.0.1:${PORT}/health`)).json()) as { active_sessions: number };
  assert.equal(active_sessions, 1, "the preview opens no session");
});
