/**
 * Request statistics: dreamFactoryFetch forwards the trace id on every
 * DreamFactory call and X-DreamFactory-Hop only to the origin of the session's
 * base URL (X-Mcp-Base-Url).
 * Run with: npm test
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { dreamFactoryFetch, sameOrigin } from "../src/dreamfactory";
import type { AuthContext } from "../src/types";

const HOP = "v1.1767225600.mcp.7.AAAAAAAAAAAAAAAAAAAAAA";

async function headersSent(auth: AuthContext): Promise<Record<string, string>> {
  const original = globalThis.fetch;
  let seen: Record<string, string> = {};
  globalThis.fetch = (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
    seen = init?.headers ?? {};
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    const result = await dreamFactoryFetch("GET", "system/service", { auth });
    assert.equal(result.ok, true);
  } finally {
    globalThis.fetch = original;
  }
  return seen;
}

test("hop and trace id go to the session's base URL", async () => {
  const h = await headersSent({ sessionToken: "s", traceId: "trace-123", hop: HOP, baseUrl: "http://web/api/v2" });
  assert.equal(h["X-DreamFactory-Trace-Id"], "trace-123");
  assert.equal(h["X-DreamFactory-Hop"], HOP);
});

test("no hop without a bound base URL (DREAMFACTORY_URL fallback)", async () => {
  const h = await headersSent({ sessionToken: "s", traceId: "trace-123", hop: HOP });
  assert.equal(h["X-DreamFactory-Trace-Id"], "trace-123");
  assert.equal(h["X-DreamFactory-Hop"], undefined);
});

test("no hop without a trace id", async () => {
  const h = await headersSent({ sessionToken: "s", hop: HOP, baseUrl: "http://web/api/v2" });
  assert.equal(h["X-DreamFactory-Hop"], undefined);
});

test("sameOrigin compares scheme, host and port", () => {
  assert.equal(sameOrigin("http://web/api/v2/system/role", "http://web/api/v2"), true);
  assert.equal(sameOrigin("http://web:80/x", "http://web/api/v2"), true);
  assert.equal(sameOrigin("https://web/x", "http://web/api/v2"), false);
  assert.equal(sameOrigin("http://web:8080/x", "http://web/api/v2"), false);
  assert.equal(sameOrigin("http://other/x", "http://web/api/v2"), false);
  assert.equal(sameOrigin("http://web/x", undefined), false);
  assert.equal(sameOrigin("http://web/x", "not a url"), false);
});
