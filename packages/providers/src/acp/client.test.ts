import test from "node:test";
import assert from "node:assert/strict";
import { HttpAcpClient } from "./client.ts";

class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  private listeners = new Map<string, Array<(event: unknown) => void>>();
  sent: string[] = [];
  url: string;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => this.emit("open", {}));
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.emit("close", {});
  }
  emit(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  receive(message: unknown) {
    this.emit("message", { data: JSON.stringify(message) });
  }
}

class SilentWebSocket {
  static instances: SilentWebSocket[] = [];
  private listeners = new Map<string, Array<(event: unknown) => void>>();
  closed = false;
  url: string;

  constructor(url: string) {
    this.url = url;
    SilentWebSocket.instances.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  send() {}
  close() {
    this.closed = true;
  }
}

test("createSession posts agent and workdir and returns the session id", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ id: "sess-1" }), { status: 201 });
  }) as unknown as typeof fetch;
  const client = new HttpAcpClient({
    baseUrl: "https://rig.test",
    token: "tok",
    fetch: fetchImpl,
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
  });
  const { sessionId } = await client.createSession({
    agent: "deepwriter",
    workdir: { kind: "clone", url: "https://git/repo.git", ref: "main" },
  });
  assert.equal(sessionId, "sess-1");
  assert.equal(calls[0].url, "https://rig.test/v1/sessions");
  assert.deepEqual(calls[0].body, {
    agent: "deepwriter",
    workdir: { kind: "clone", url: "https://git/repo.git", ref: "main" },
  });
});

test("createSession sends env but not mcpServers", async () => {
  const calls: Array<{ url: string; body: unknown }> = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    calls.push({ url: String(url), body: JSON.parse(String(init.body)) });
    return new Response(JSON.stringify({ id: "sess-1" }), { status: 201 });
  }) as unknown as typeof fetch;
  const client = new HttpAcpClient({
    baseUrl: "https://rig.test",
    token: "tok",
    fetch: fetchImpl,
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
  });
  await client.createSession({
    agent: "deepwriter",
    env: { ROAST_MCP_TOKEN: "tok" },
    mcpServers: [{ name: "roast", command: "npx" }],
  });
  const body = calls[0].body as Record<string, unknown>;
  assert.deepEqual(body.env, { ROAST_MCP_TOKEN: "tok" });
  assert.equal("mcpServers" in body, false);
});

test("connect streams updates and resolves prompt", async () => {
  const client = new HttpAcpClient({
    baseUrl: "https://rig.test",
    token: "tok",
    WebSocketImpl: FakeWebSocket as unknown as typeof WebSocket,
  });
  const updates: unknown[] = [];
  const connection = await client.connect("sess-1", {
    onUpdate: (u) => updates.push(u),
    onStatus: () => {},
  });
  const ws = FakeWebSocket.instances.at(-1)!;
  assert.match(ws.url, /\/v1\/sessions\/sess-1\/acp\/ws\?token=tok/);

  const pending = connection.prompt("please fix");
  const request = JSON.parse(ws.sent.at(-1)!) as { id: number; method: string };
  assert.equal(request.method, "session/prompt");
  ws.receive({
    jsonrpc: "2.0",
    method: "session/update",
    params: { sessionId: "sess-1", update: { sessionUpdate: "agent_message_chunk" } },
  });
  ws.receive({ jsonrpc: "2.0", id: request.id, result: { stopReason: "end_turn" } });
  assert.deepEqual(await pending, { stopReason: "end_turn" });
  assert.equal(updates.length, 1);
});

test("connect rejects and closes the socket when the handshake times out", async () => {
  const client = new HttpAcpClient({
    baseUrl: "https://rig.test",
    token: "tok",
    WebSocketImpl: SilentWebSocket as unknown as typeof WebSocket,
    handshakeTimeoutMs: 10,
  });
  await assert.rejects(
    () => client.connect("sess-1", { onUpdate: () => {}, onStatus: () => {} }),
    /handshake timed out/,
  );
  assert.equal(SilentWebSocket.instances.at(-1)!.closed, true);
});
