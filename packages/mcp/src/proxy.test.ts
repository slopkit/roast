import test from "node:test";
import assert from "node:assert/strict";
import { forward } from "./proxy.ts";

test("forwards a request and returns the JSON-RPC response", async () => {
  const seen: Array<{ url: string; auth: string | undefined; body: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    seen.push({
      url: String(url),
      auth: (init.headers as Record<string, string>).Authorization,
      body: JSON.parse(String(init.body)),
    });
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { ok: true } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    });
  }) as unknown as typeof fetch;

  const response = await forward(
    { jsonrpc: "2.0", id: 1, method: "ping" },
    { url: "https://roast.test/mcp", token: "tok", fetch: fetchImpl },
  );
  assert.deepEqual(seen[0]?.body, { jsonrpc: "2.0", id: 1, method: "ping" });
  assert.equal(seen[0]?.auth, "Bearer tok");
  assert.deepEqual(response, { jsonrpc: "2.0", id: 1, result: { ok: true } });
});

test("a notification produces no response", async () => {
  const fetchImpl = (async () => new Response(null, { status: 202 })) as unknown as typeof fetch;
  const response = await forward(
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { url: "https://roast.test/mcp", token: "tok", fetch: fetchImpl },
  );
  assert.equal(response, null);
});

test("an upstream failure becomes a JSON-RPC error", async () => {
  const fetchImpl = (async () => new Response("nope", { status: 500 })) as unknown as typeof fetch;
  const response = await forward(
    { jsonrpc: "2.0", id: 2, method: "ping" },
    { url: "https://roast.test/mcp", token: "tok", fetch: fetchImpl },
  );
  assert.equal((response as { error: { code: number } }).error.code, -32000);
});
