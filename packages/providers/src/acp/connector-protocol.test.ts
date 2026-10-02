import test from "node:test";
import assert from "node:assert/strict";
import { ConnectorAcpClient, type ConnectorMessage, type ConnectorSocket } from "./connector-protocol.js";

class FakeSocket implements ConnectorSocket {
  sent: ConnectorMessage[] = [];
  open = true;
  throwOnSend = false;
  private messages: Array<(m: ConnectorMessage) => void> = [];
  private closes: Array<() => void> = [];
  send(message: ConnectorMessage) {
    if (this.throwOnSend) throw new Error("send failed");
    this.sent.push(message);
  }
  onMessage(listener: (m: ConnectorMessage) => void) {
    this.messages.push(listener);
    return () => {};
  }
  onClose(listener: () => void) {
    this.closes.push(listener);
    return () => {};
  }
  isOpen() {
    return this.open;
  }
  receive(message: ConnectorMessage) {
    for (const listener of this.messages) listener(message);
  }
  remoteClose() {
    for (const listener of this.closes) listener();
  }
}

test("correlates createSession, attach, and prompt over the socket", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const created = client.createSession({ agent: "coder" });
  const createRequest = socket.sent.at(-1) as { id: string };
  socket.receive({ type: "result", id: createRequest.id, ok: true, result: { sessionId: "s1" } });
  assert.deepEqual(await created, { sessionId: "s1" });

  const updates: unknown[] = [];
  const connecting = client.connect("s1", { onUpdate: (u) => updates.push(u), onStatus: () => {} });
  const attach = socket.sent.at(-1) as { id: string };
  socket.receive({ type: "result", id: attach.id, ok: true });
  const connection = await connecting;
  socket.receive({ type: "update", sessionId: "s1", update: { sessionUpdate: "agent_message_chunk" } });
  assert.deepEqual(updates, [{ sessionUpdate: "agent_message_chunk" }]);

  const prompted = connection.prompt("fix it");
  const prompt = socket.sent.at(-1) as { id: string };
  socket.receive({ type: "result", id: prompt.id, ok: true, result: { stopReason: "end_turn" } });
  assert.deepEqual(await prompted, { stopReason: "end_turn" });
});

function lastId(socket: FakeSocket): string {
  return (socket.sent.at(-1) as { id: string }).id;
}

async function openConnection(
  socket: FakeSocket,
  client: ConnectorAcpClient,
  sessionId: string,
  onStatus: (status: string) => void = () => {},
) {
  const connecting = client.connect(sessionId, { onUpdate: () => {}, onStatus });
  socket.receive({ type: "result", id: lastId(socket), ok: true });
  return connecting;
}

test("error result rejects createSession", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const created = client.createSession({ agent: "coder" });
  socket.receive({ type: "result", id: lastId(socket), ok: false, error: "boom" });
  await assert.rejects(created, /boom/);
});

test("error result rejects prompt", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const created = client.createSession({ agent: "coder" });
  socket.receive({ type: "result", id: lastId(socket), ok: true, result: { sessionId: "s1" } });
  await created;
  const connection = await openConnection(socket, client, "s1");
  const prompted = connection.prompt("fix it");
  socket.receive({ type: "result", id: lastId(socket), ok: false, error: "nope" });
  await assert.rejects(prompted, /nope/);
});

test("remote close rejects pending and notifies each session once", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const statusesA: string[] = [];
  const statusesB: string[] = [];
  await openConnection(socket, client, "a", (s) => statusesA.push(s));
  await openConnection(socket, client, "b", (s) => statusesB.push(s));

  const pending = client.createSession({ agent: "coder" });
  socket.remoteClose();
  await assert.rejects(pending, /connector socket closed/);
  assert.deepEqual(statusesA, ["closed"]);
  assert.deepEqual(statusesB, ["closed"]);

  socket.remoteClose();
  assert.deepEqual(statusesA, ["closed"]);
  assert.deepEqual(statusesB, ["closed"]);
});

test("rejects requests when the socket is offline", async () => {
  const socket = new FakeSocket();
  socket.open = false;
  const client = new ConnectorAcpClient({ socket });
  await assert.rejects(client.createSession({ agent: "coder" }), /connector is offline/);
  assert.equal(socket.sent.length, 0);
});

test("a synchronous send failure rejects the request", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  socket.throwOnSend = true;
  await assert.rejects(client.createSession({ agent: "coder" }), /send failed/);
});

test("a request with no reply rejects after the timeout and clears the pending entry", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket, requestTimeoutMs: 10 });
  await assert.rejects(
    client.createSession({ agent: "coder" }),
    /connector request timed out/,
  );
  const pending = (client as unknown as { pending: Map<string, unknown> }).pending;
  assert.equal(pending.size, 0);
});

test("connection.cancel sends a cancel request", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const connection = await openConnection(socket, client, "s1");

  const cancelling = connection.cancel();
  const cancel = socket.sent.at(-1) as { id: string; type: string; sessionId: string };
  assert.equal(cancel.type, "cancel");
  assert.equal(cancel.sessionId, "s1");
  socket.receive({ type: "result", id: cancel.id, ok: true });
  await cancelling;
});

test("a failed attach leaves no session registered", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const statuses: string[] = [];
  const connecting = client.connect("s1", { onUpdate: () => {}, onStatus: (s) => statuses.push(s) });
  socket.receive({ type: "result", id: lastId(socket), ok: false, error: "no session" });
  await assert.rejects(connecting, /no session/);

  socket.remoteClose();
  assert.deepEqual(statuses, []);
});

test("connection.close is best-effort when the socket is offline", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const connection = await openConnection(socket, client, "s1");

  socket.open = false;
  socket.sent = [];
  connection.close();
  assert.equal(socket.sent.length, 0);
});

test("createSession forwards env and mcpServers", async () => {
  const socket = new FakeSocket();
  const client = new ConnectorAcpClient({ socket });
  const created = client.createSession({
    agent: "coder",
    env: { ROAST_MCP_TOKEN: "tok" },
    mcpServers: [{ name: "roast", command: "npx", args: ["-y", "@slopkit/roast-mcp"] }],
  });
  const request = socket.sent.at(-1) as { id: string; env?: unknown; mcpServers?: unknown };
  assert.deepEqual(request.env, { ROAST_MCP_TOKEN: "tok" });
  assert.deepEqual(request.mcpServers, [
    { name: "roast", command: "npx", args: ["-y", "@slopkit/roast-mcp"] },
  ]);
  socket.receive({ type: "result", id: request.id, ok: true, result: { sessionId: "s1" } });
  await created;
});

