import test from "node:test";
import assert from "node:assert/strict";
import { ConnectorAcpClient, type ConnectorMessage, type ConnectorSocket } from "./connector-protocol.js";

class FakeSocket implements ConnectorSocket {
  sent: ConnectorMessage[] = [];
  open = true;
  private messages: Array<(m: ConnectorMessage) => void> = [];
  private closes: Array<() => void> = [];
  send(message: ConnectorMessage) {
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
