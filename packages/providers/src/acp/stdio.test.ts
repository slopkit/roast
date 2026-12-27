import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { StdioAcpClient } from "./stdio.ts";

class FakeChild {
  stdin = new PassThrough();
  stdout = new PassThrough();
  killed = false;
  killCount = 0;
  autoRespond = true;
  received: Array<{ id?: number; method: string; params: unknown }> = [];
  private exitListeners: Array<(code: number | null) => void> = [];
  private errorListeners: Array<(error: Error) => void> = [];
  private readonly replies: (method: string, params: unknown) => unknown;

  constructor(replies: (method: string, params: unknown) => unknown) {
    this.replies = replies;
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const request = JSON.parse(line) as { id?: number; method: string; params: unknown };
        this.received.push(request);
        if (!this.autoRespond || typeof request.id !== "number") continue;
        const result = this.replies(request.method, request.params);
        this.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`);
      }
    });
  }
  kill() {
    this.killed = true;
    this.killCount += 1;
    return true;
  }
  on(event: "exit" | "error", listener: (arg: number | null | Error) => void) {
    if (event === "exit") this.exitListeners.push(listener as (code: number | null) => void);
    if (event === "error") this.errorListeners.push(listener as (error: Error) => void);
    return this;
  }
  emitUpdate(update: unknown) {
    this.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } })}\n`,
    );
  }
  emitExit(code: number | null = 0) {
    for (const listener of this.exitListeners) listener(code);
  }
  emitError(error: Error) {
    for (const listener of this.errorListeners) listener(error);
  }
}

function agentReplies(method: string): unknown {
  if (method === "initialize") return { protocolVersion: 1 };
  if (method === "session/new") return { sessionId: "s1" };
  if (method === "session/prompt") return { stopReason: "end_turn" };
  return {};
}

test("spawns an agent, creates a session, and streams updates", async () => {
  const child = new FakeChild(agentReplies);
  const client = new StdioAcpClient({
    command: "my-agent",
    spawn: () => child,
  });
  const { sessionId } = await client.createSession({ agent: "my-agent" });
  assert.equal(sessionId, "s1");

  const updates: unknown[] = [];
  const connection = await client.connect(sessionId, {
    onUpdate: (u) => updates.push(u),
    onStatus: () => {},
  });
  child.emitUpdate({ sessionUpdate: "agent_message_chunk" });
  assert.deepEqual(updates, [{ sessionUpdate: "agent_message_chunk" }]);
  assert.deepEqual(await connection.prompt("fix it"), { stopReason: "end_turn" });
  connection.close();
  assert.equal(child.killed, true);
});

test("connect rejects for an unknown session", async () => {
  const client = new StdioAcpClient({ command: "my-agent", spawn: () => new FakeChild(agentReplies) });
  await assert.rejects(client.connect("missing", { onUpdate: () => {}, onStatus: () => {} }));
});

test("cancel sends a session/cancel notification", async () => {
  const child = new FakeChild(agentReplies);
  const client = new StdioAcpClient({ command: "my-agent", spawn: () => child });
  const { sessionId } = await client.createSession({ agent: "my-agent" });
  const connection = await client.connect(sessionId, { onUpdate: () => {}, onStatus: () => {} });
  await connection.cancel();
  assert.deepEqual(
    child.received.find((request) => request.method === "session/cancel"),
    { jsonrpc: "2.0", method: "session/cancel", params: { sessionId: "s1" } },
  );
});

test("a request rejects immediately once the child has exited", async () => {
  const child = new FakeChild(agentReplies);
  const client = new StdioAcpClient({ command: "my-agent", spawn: () => child });
  const { sessionId } = await client.createSession({ agent: "my-agent" });
  const connection = await client.connect(sessionId, { onUpdate: () => {}, onStatus: () => {} });
  child.emitExit(0);
  await assert.rejects(connection.prompt("fix it"), /not running/);
});

test("child exit rejects an in-flight request and removes the session", async () => {
  const child = new FakeChild(agentReplies);
  const client = new StdioAcpClient({ command: "my-agent", spawn: () => child });
  const { sessionId } = await client.createSession({ agent: "my-agent" });
  const connection = await client.connect(sessionId, { onUpdate: () => {}, onStatus: () => {} });
  child.autoRespond = false;
  const pending = connection.prompt("fix it");
  child.emitExit(0);
  await assert.rejects(pending, /exited/);
  await assert.rejects(
    client.connect(sessionId, { onUpdate: () => {}, onStatus: () => {} }),
    /Unknown stdio session/,
  );
});

test("createSession kills the child when setup fails", async () => {
  const child = new FakeChild((method) => {
    if (method === "session/new") return {};
    return { protocolVersion: 1 };
  });
  const client = new StdioAcpClient({ command: "my-agent", spawn: () => child });
  await assert.rejects(client.createSession({ agent: "my-agent" }), /sessionId/);
  assert.equal(child.killed, true);
});

test("close is idempotent and removes the session", async () => {
  const child = new FakeChild(agentReplies);
  const client = new StdioAcpClient({ command: "my-agent", spawn: () => child });
  const { sessionId } = await client.createSession({ agent: "my-agent" });
  const connection = await client.connect(sessionId, { onUpdate: () => {}, onStatus: () => {} });
  connection.close();
  connection.close();
  assert.equal(child.killCount, 1);
  await assert.rejects(
    client.connect(sessionId, { onUpdate: () => {}, onStatus: () => {} }),
    /Unknown stdio session/,
  );
});

test("createSession sends mcpServers and spawns with env", async () => {
  const seenSpawns: Array<{ env?: NodeJS.ProcessEnv }> = [];
  const child = new FakeChild((method, params) => {
    if (method === "initialize") return { protocolVersion: 1 };
    if (method === "session/new") {
      seenSpawns.push({ env: undefined });
      assert.deepEqual((params as { mcpServers: unknown }).mcpServers, [
        { name: "roast", command: "npx" },
      ]);
      return { sessionId: "s1" };
    }
    return {};
  });
  const client = new StdioAcpClient({
    command: "my-agent",
    spawn: (_command, _args, options) => {
      seenSpawns[0] = { env: options.env };
      return child;
    },
  });
  await client.createSession({
    agent: "my-agent",
    env: { ROAST_MCP_TOKEN: "tok" },
    mcpServers: [{ name: "roast", command: "npx" }],
  });
  assert.equal(seenSpawns[0].env?.ROAST_MCP_TOKEN, "tok");
});

test("child error rejects pending requests, reports error status, and removes the session", async () => {
  const child = new FakeChild(agentReplies);
  const client = new StdioAcpClient({ command: "my-agent", spawn: () => child });
  const { sessionId } = await client.createSession({ agent: "my-agent" });
  const statuses: string[] = [];
  const connection = await client.connect(sessionId, {
    onUpdate: () => {},
    onStatus: (status) => statuses.push(status),
  });
  child.autoRespond = false;
  const pending = connection.prompt("fix it");
  child.emitError(new Error("spawn failed"));
  await assert.rejects(pending, /spawn failed/);
  assert.deepEqual(statuses, ["open", "error"]);
  await assert.rejects(
    client.connect(sessionId, { onUpdate: () => {}, onStatus: () => {} }),
    /Unknown stdio session/,
  );
});
