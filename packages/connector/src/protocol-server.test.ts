import test from "node:test";
import assert from "node:assert/strict";
import type { AcpClient, AcpConnection, ConnectorEvent } from "@slopkit/roast-providers";
import { createConnectorBridge } from "./protocol-server.js";

test("bridges createSession, attach, prompt, and cancel to the local client", async () => {
  const events: ConnectorEvent[] = [];
  let prompted = "";
  let cancelled = false;
  const connection: AcpConnection = {
    async prompt(text) {
      prompted = text;
      return { stopReason: "end_turn" };
    },
    async cancel() {
      cancelled = true;
    },
    close() {},
  };
  const client: AcpClient = {
    async createSession() {
      return { sessionId: "s1" };
    },
    async connect(_id, handlers) {
      handlers.onStatus("open");
      return connection;
    },
  };
  const bridge = createConnectorBridge({ client, send: (event) => events.push(event) });

  await bridge.handle({ type: "createSession", id: "1", agent: "coder" });
  await bridge.handle({ type: "attach", id: "2", sessionId: "s1" });
  await bridge.handle({ type: "prompt", id: "3", sessionId: "s1", text: "fix it" });
  await bridge.handle({ type: "cancel", id: "4", sessionId: "s1" });

  assert.deepEqual(events, [
    { type: "result", id: "1", ok: true, result: { sessionId: "s1" } },
    { type: "status", sessionId: "s1", state: "open" },
    { type: "result", id: "2", ok: true },
    { type: "result", id: "3", ok: true, result: { stopReason: "end_turn" } },
    { type: "result", id: "4", ok: true },
  ]);
  assert.equal(prompted, "fix it");
  assert.equal(cancelled, true);
});

test("forwards env and mcpServers to the local client", async () => {
  const events: ConnectorEvent[] = [];
  const inputs: unknown[] = [];
  const client: AcpClient = {
    async createSession(input) {
      inputs.push(input);
      return { sessionId: "s1" };
    },
    async connect() {
      throw new Error("not used");
    },
  };
  const bridge = createConnectorBridge({ client, send: (event) => events.push(event) });

  await bridge.handle({
    type: "createSession",
    id: "1",
    agent: "coder",
    env: { ROAST_MCP_TOKEN: "tok" },
    mcpServers: [{ name: "roast", command: "npx", args: ["-y", "@slopkit/roast-mcp"] }],
  });

  assert.deepEqual(inputs, [
    {
      agent: "coder",
      env: { ROAST_MCP_TOKEN: "tok" },
      mcpServers: [{ name: "roast", command: "npx", args: ["-y", "@slopkit/roast-mcp"] }],
    },
  ]);
  assert.deepEqual(events, [
    { type: "result", id: "1", ok: true, result: { sessionId: "s1" } },
  ]);
});
