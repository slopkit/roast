import test from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error a browser file without types
import { createDirectAcp } from "../../../toolbar/direct.js";

/** Refuses the session on the first connection, as a runtime does while it is `creating`. */
class Runtime extends EventTarget {
  static opened: Runtime[] = [];
  sent: any[] = [];
  private closed = false;

  constructor(_url: string) {
    super();
    Runtime.opened.push(this);
    queueMicrotask(() => this.dispatchEvent(new Event("open")));
  }
  receive(message: object) {
    const data = JSON.stringify({ jsonrpc: "2.0", ...message });
    this.dispatchEvent(new MessageEvent("message", { data }));
  }
  send(data: string) {
    const message = JSON.parse(data);
    this.sent.push(message);
    if (message.method === "initialize") this.receive({ id: message.id, result: {} });
    if (message.method === "session/load") {
      const ready = Runtime.opened.length > 1;
      this.receive({ id: message.id, ...(ready ? { result: {} } : { error: { message: "creating" } }) });
    }
    if (message.method === "session/prompt") {
      const options = [
        { optionId: "no", kind: "reject_once" },
        { optionId: "yes", kind: "allow_once" },
      ];
      this.receive({ id: "ask", method: "session/request_permission", params: { options } });
      this.receive({ method: "session/update", params: { update: { sessionUpdate: "plan" } } });
      this.receive({ method: "_rig/git_status", params: {} });
      this.receive({ id: message.id, result: { stopReason: "end_turn" } });
    }
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    queueMicrotask(() => this.dispatchEvent(new Event("close")));
  }
}

test("the direct transport waits for the session, prompts, answers and cancels", async () => {
  const seen: string[] = [];
  const acp = createDirectAcp({
    url: "wss://rig.test/v1/acp",
    sessionId: "sess-1",
    token: "tok",
    WebSocketImpl: Runtime,
    setTimeoutImpl: (next: () => void) => setTimeout(next, 0),
  });
  acp.source({
    onStatus: (state: string) => seen.push(state),
    onUpdate: (update: { sessionUpdate: string }) => seen.push(update.sessionUpdate),
    onNotification: (message: { method: string }) => seen.push(message.method),
  });
  assert.deepEqual(await acp.prompt("hello"), { stopReason: "end_turn" });
  await acp.cancel();
  const [first, second] = Runtime.opened;
  assert.equal(first.sent[0].params._meta.sessionToken, "tok");
  const answer = second.sent.find((message) => message.id === "ask");
  assert.equal(answer.result.outcome.optionId, "yes");
  assert.equal(second.sent.at(-1).method, "session/cancel");
  assert.deepEqual(seen, ["connecting", "connecting", "open", "plan", "_rig/git_status"]);
  second.close();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(seen.at(-1), "closed");
});
