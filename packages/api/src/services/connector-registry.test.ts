import test from "node:test";
import assert from "node:assert/strict";
import { createConnectorRegistry, type LiveSocket } from "./connector-registry.js";

class FakeRaw implements LiveSocket {
  sent: string[] = [];
  closed = false;
  closeCode?: number;
  send(data: string) {
    this.sent.push(data);
  }
  close(code?: number) {
    this.closed = true;
    this.closeCode = code;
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

test("replacing a connector closes and notifies the previous socket exactly once", () => {
  const registry = createConnectorRegistry();
  const firstRaw = new FakeRaw();
  const first = registry.register("p1", firstRaw);
  const closes: Array<Error | undefined> = [];
  first.onClose((error) => closes.push(error));

  const secondRaw = new FakeRaw();
  const second = registry.register("p1", secondRaw);

  assert.equal(firstRaw.closed, true);
  assert.equal(firstRaw.closeCode, 4000);
  assert.equal(closes.length, 1);
  assert.equal(first.isOpen(), false);
  assert.equal(registry.socketFor("p1"), second);
  assert.equal(registry.isOnline("p1"), true);

  first.send({ type: "hello", v: 1 });
  assert.deepEqual(firstRaw.sent, []);

  registry.handleClose("p1", firstRaw);
  assert.equal(closes.length, 1);
  assert.equal(registry.isOnline("p1"), true);

  second.send({ type: "hello", v: 1 });
  assert.deepEqual(JSON.parse(secondRaw.sent[0]), { type: "hello", v: 1 });
});
