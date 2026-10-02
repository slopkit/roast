import test from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { StdioAcpClient } from "./stdio.js";

class FakeChild {
  stdin = new PassThrough();
  stdout = new PassThrough();
  killed = false;
  private exitListeners: Array<(code: number | null) => void> = [];
  constructor(private readonly replies: (method: string, params: unknown) => unknown) {
    this.stdin.on("data", (chunk: Buffer) => {
      for (const line of String(chunk).split("\n").filter(Boolean)) {
        const request = JSON.parse(line) as { id: number; method: string; params: unknown };
        const result = this.replies(request.method, request.params);
        this.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id: request.id, result })}\n`);
      }
    });
  }
  kill() {
    this.killed = true;
    return true;
  }
  on(event: "exit", listener: (code: number | null) => void) {
    if (event === "exit") this.exitListeners.push(listener);
    return this;
  }
  emitUpdate(update: unknown) {
    this.stdout.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "s1", update } })}\n`,
    );
  }
}

test("spawns an agent, creates a session, and streams updates", async () => {
  const child = new FakeChild((method) => {
    if (method === "initialize") return { protocolVersion: 1 };
    if (method === "session/new") return { sessionId: "s1" };
    if (method === "session/prompt") return { stopReason: "end_turn" };
    return {};
  });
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
