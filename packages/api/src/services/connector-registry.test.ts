import test from "node:test";
import assert from "node:assert/strict";
import { createConnectorRegistry, type LiveSocket } from "./connector-registry.js";

class FakeRaw implements LiveSocket {
  sent: string[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

test("registers, routes messages, and unregisters a connector socket", () => {
  const registry = createConnectorRegistry();
  const connects: string[] = [];
  registry.onConnect((projectId) => connects.push(projectId));

  const raw = new FakeRaw();
  const client = registry.register("p1", raw);
  assert.deepEqual(connects, ["p1"]);
  assert.equal(registry.isOnline("p1"), true);
  assert.equal(registry.socketFor("p1"), client);

  const received: unknown[] = [];
  client.onMessage((message) => received.push(message));
  registry.handleMessage("p1", raw, JSON.stringify({ type: "status", sessionId: "s1", state: "open" }));
  assert.deepEqual(received, [{ type: "status", sessionId: "s1", state: "open" }]);

  client.send({ type: "hello", v: 1 });
  assert.deepEqual(JSON.parse(raw.sent[0]), { type: "hello", v: 1 });

  registry.handleClose("p1", raw);
  assert.equal(registry.isOnline("p1"), false);
});
