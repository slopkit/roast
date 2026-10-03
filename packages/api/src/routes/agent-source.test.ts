import { describe, test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error the toolbar is plain JS outside this package's tsconfig rootDir
import { createAgentSource } from "../../../toolbar/agent-source.js";

class FakeSocket {
  static instances: FakeSocket[] = [];
  url: string;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((ev: { data: string }) => void) | null = null;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.closed = true;
  }
}

function fakeTimers() {
  const timeouts: Array<{ fn: () => void; ms: number; id: number }> = [];
  const intervals: Array<{ fn: () => void; ms: number; id: number }> = [];
  let nextId = 1;
  return {
    timers: {
      setTimeout: (fn: () => void, ms: number) => {
        const id = nextId++;
        timeouts.push({ fn, ms, id });
        return id;
      },
      clearTimeout: (id: number) => {
        const i = timeouts.findIndex((t) => t.id === id);
        if (i >= 0) timeouts.splice(i, 1);
      },
      setInterval: (fn: () => void, ms: number) => {
        const id = nextId++;
        intervals.push({ fn, ms, id });
        return id;
      },
      clearInterval: (id: number) => {
        const i = intervals.findIndex((t) => t.id === id);
        if (i >= 0) intervals.splice(i, 1);
      },
    },
    timeouts,
    intervals,
  };
}

function collect() {
  const updates: unknown[] = [];
  const statuses: string[] = [];
  return { updates, statuses, handlers: { onUpdate: (u: unknown) => updates.push(u), onStatus: (s: string) => statuses.push(s) } };
}

describe("createAgentSource", () => {
  test("forwards only session/update events and ignores other message kinds", () => {
    FakeSocket.instances = [];
    const t = fakeTimers();
    const source = createAgentSource({
      url: "wss://roast.test/v1/reviews/r1/ws",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      timers: t.timers,
    });
    const c = collect();
    const dispose = source(c.handlers);
    const sock = FakeSocket.instances[0]!;
    sock.onopen?.();
    sock.onmessage?.({ data: JSON.stringify({ type: "event", event: { update: { sessionUpdate: "agent_message_chunk" } } }) });
    sock.onmessage?.({ data: JSON.stringify({ type: "status", state: "running" }) });
    sock.onmessage?.({ data: JSON.stringify({ type: "comment", commentId: "c1" }) });
    assert.deepEqual(c.updates, [{ sessionUpdate: "agent_message_chunk" }]);
    assert.equal(c.statuses.at(-1), "open");
    dispose();
  });

  test("reconnects after close and stops on dispose", () => {
    FakeSocket.instances = [];
    const t = fakeTimers();
    const source = createAgentSource({
      url: "wss://roast.test/v1/reviews/r1/ws",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      timers: t.timers,
    });
    const c = collect();
    const dispose = source(c.handlers);
    FakeSocket.instances[0]!.onopen?.();
    FakeSocket.instances[0]!.onclose?.();
    assert.equal(c.statuses.at(-1), "closed");
    assert.ok(t.timeouts.length >= 1, "a reconnect timer is scheduled");
    t.timeouts.at(-1)!.fn();
    assert.equal(FakeSocket.instances.length, 2, "a new socket is opened");
    dispose();
    const before = t.timeouts.length;
    FakeSocket.instances[1]!.onclose?.();
    assert.equal(t.timeouts.length, before, "no reconnect after dispose");
  });

  test("skips replayed events by seq and forwards live ones after reconnect", () => {
    FakeSocket.instances = [];
    const t = fakeTimers();
    const source = createAgentSource({
      url: "wss://roast.test/v1/reviews/r1/ws",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      timers: t.timers,
    });
    const c = collect();
    const dispose = source(c.handlers);
    const first = FakeSocket.instances[0]!;
    first.onopen?.();
    first.onmessage?.({ data: JSON.stringify({ type: "event", event: { seq: 1, update: { u: 1 } } }) });
    assert.deepEqual(c.updates, [{ u: 1 }]);

    first.onclose?.();
    t.timeouts.at(-1)!.fn();
    const second = FakeSocket.instances[1]!;
    second.onopen?.();
    second.onmessage?.({ data: JSON.stringify({ type: "event", event: { seq: 1, update: { u: 1 } } }) });
    second.onmessage?.({ data: JSON.stringify({ type: "event", event: { seq: 2, update: { u: 2 } } }) });
    assert.deepEqual(c.updates, [{ u: 1 }, { u: 2 }]);
    dispose();
  });

  test("does not reconnect when the socket closes before opening", () => {
    FakeSocket.instances = [];
    const t = fakeTimers();
    const source = createAgentSource({
      url: "wss://roast.test/v1/reviews/r1/ws",
      WebSocketImpl: FakeSocket as unknown as typeof WebSocket,
      timers: t.timers,
    });
    const c = collect();
    const dispose = source(c.handlers);
    FakeSocket.instances[0]!.onclose?.();
    assert.equal(c.statuses.at(-1), "error");
    assert.equal(t.timeouts.length, 0, "no reconnect scheduled");
    assert.equal(FakeSocket.instances.length, 1, "no new socket opened");
    dispose();
  });
});
