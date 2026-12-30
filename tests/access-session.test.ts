/**
 * What df-mcp-server sends for a session and what of it reaches the tools: the setting drafts_only, the address of the
 * interface, the mark of the internal call and the client's name.
 *
 * Run with: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { FakeDreamFactory } from "./fake-dreamfactory";

const PORT = 3796; // off the ports of the other tests

test("drafts_only is read with every request, and the name a client gives itself goes on to DreamFactory", async (t) => {
  const fake = new FakeDreamFactory();
  const base = await fake.start();
  const child = spawn(process.execPath, ["--import", "tsx", new URL("../src/index.ts", import.meta.url).pathname], {
    env: { ...process.env, MCP_SYSTEM_DAEMON_PORT: String(PORT), MCP_SYSTEM_DAEMON_HOST: "127.0.0.1", MCP_INTERNAL_KEY: "", MCP_TRUST_LOOPBACK: "", DREAMFACTORY_URL: "http://127.0.0.1:2/api/v2" },
    stdio: "ignore",
  });
  t.after(() => {
    child.kill("SIGTERM");
    fake.stop();
  });
  for (let i = 0; ; i++) {
    if (await fetch(`http://127.0.0.1:${PORT}/health`).then((res) => res.ok, () => false)) break;
    assert.ok(i < 75, "the server did not start");
    await delay(200);
  }

  let session = "";
  let name = "demo"; // what the server knows by itself, such as the name of a key
  const send = async (payload: Record<string, unknown>, config: Record<string, unknown>) => {
    const res = await fetch(`http://127.0.0.1:${PORT}/mcp/admin`, {
      method: "POST",
      headers: {
        "content-type": "application/json", accept: "application/json, text/event-stream",
        "x-dreamfactory-session-token": "session", "x-dreamfactory-trace-id": "trace-9", "x-dreamfactory-hop": "signed", "x-mcp-client-name": name, "x-mcp-base-url": base,
        ...(session ? { "mcp-session-id": session } : {}),
      },
      body: JSON.stringify({ _mcpPayload: { jsonrpc: "2.0", ...payload }, _mcpConfig: config, _mcpPlace: { origin: "https://df.example.com", interface: "https://df.example.com/#/" } }),
    });
    session ||= res.headers.get("mcp-session-id") ?? "";
    const text = await res.text();
    const line = text.split("\n").filter((one) => one.startsWith("data:")).pop();
    return text ? JSON.parse(line ? line.slice(5) : text) : null;
  };
  const tool = async (name: string, args: unknown, config: Record<string, unknown>) => (await send({ id: 2, method: "tools/call", params: { name, arguments: args } }, config)).result.content[0].text as string;

  const start = await send({ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "claude-ai", title: "Claude \u2013 desktop", version: "0" } } }, { drafts_only: true });
  assert.match(start.result.instructions, /draft_access, which gives the address of a page/);
  await send({ method: "notifications/initialized" }, { drafts_only: true });

  const draft = { callers: [{ name: "Portal", api: "lending", tables: ["loan"] }] };
  const names = async (config: Record<string, unknown>) => (await send({ id: 3, method: "tools/list", params: {} }, config)).result.tools.map((one: { name: string }) => one.name) as string[];
  assert.ok(!(await names({ drafts_only: true })).includes("make_live"));
  assert.match(await tool("draft_access", draft, { drafts_only: true }), /https:\/\/df\.example\.com\/#\/draft\?id=keptdraft/);
  assert.equal(fake.apps.size, 0);

  assert.ok((await names({ drafts_only: false })).includes("make_live"));
  await tool("draft_access", draft, { drafts_only: false });
  assert.match(await tool("make_live", {}, { drafts_only: false }), /^Live now/m);
  assert.equal(fake.apps.size, 1);

  const own = fake.seen.filter((one) => !one.headers["x-dreamfactory-api-key"]);
  assert.ok(own.length > 0);
  assert.ok(own.every((one) => one.headers["x-dreamfactory-hop"] === "signed" && one.headers["x-mcp-client-name"] === "Claude desktop"));
  assert.match(fake.kept[0].name, /^Prepared by Claude desktop: /);

  // a client that says nothing of itself has the name the server knows
  session = "";
  name = "Registered";
  await send({ id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: " ", version: "0" } } }, {});
  await tool("look_at_data", { api: "lending" }, {});
  assert.equal(fake.seen[fake.seen.length - 1].headers["x-mcp-client-name"], "Registered");
});
