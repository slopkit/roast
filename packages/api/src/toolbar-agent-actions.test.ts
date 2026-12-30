import test from "node:test";
import type { TestContext } from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settled } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const toolbar = (name: string) =>
  import(fileURLToPath(new URL(`../../toolbar/${name}`, import.meta.url)));
const { wireAgentActions } = await toolbar("agent-actions.js");
const { createApiClient } = await toolbar("api.js");

interface ErrorEntry {
  sessionUpdate: string;
  content: { text: string };
  _meta: { error: boolean };
}

class FakeChat extends EventTarget {
  entries: ErrorEntry[] = [];
  finished = 0;
  appendUpdate(update: ErrorEntry) {
    this.entries.push(update);
  }
  finishTurn() {
    this.finished += 1;
  }
}

/** A chat wired to the review routes, which give the same answer to everything. */
function setup(t: TestContext, answer: () => Response) {
  const sent: Array<{ url: string; body: unknown }> = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)) });
    return answer();
  });
  const api = createApiClient({ apiUrl: "https://roast.test", projectId: "p1", token: "tok" });
  const chat = new FakeChat();
  wireAgentActions(chat, {
    prompt: (text: string) => api.promptAgent("rev-1", text),
    cancel: () => api.cancelAgent("rev-1"),
  });
  return {
    chat,
    sent,
    async say(text: string) {
      chat.dispatchEvent(new CustomEvent("prompt", { detail: { text } }));
      await settled();
      await settled();
    },
    async stop() {
      chat.dispatchEvent(new CustomEvent("stop"));
      await settled();
      await settled();
    },
  };
}

test("a prompt the server refuses is reported in the chat and ends its turn", async (t) => {
  const { chat, sent, say } = setup(t, () =>
    Response.json({ error: "Invalid or expired token" }, { status: 401 }),
  );
  await say(" fix the title ");
  assert.deepEqual(sent, [
    {
      url: "https://roast.test/v1/reviews/rev-1/prompt",
      body: { projectId: "p1", text: "fix the title" },
    },
  ]);
  assert.equal(chat.entries.length, 1);
  assert.equal(chat.entries[0].sessionUpdate, "agent_message_chunk");
  assert.equal(chat.entries[0]._meta.error, true);
  assert.match(chat.entries[0].content.text, /not sent.*Invalid or expired token/);
  assert.equal(chat.finished, 1);
});

test("a stop the server refuses is reported and leaves the turn running", async (t) => {
  const { chat, sent, stop } = setup(t, () => new Response("oops", { status: 500 }));
  await stop();
  assert.equal(sent[0].url, "https://roast.test/v1/reviews/rev-1/cancel");
  assert.equal(chat.entries.length, 1);
  assert.match(chat.entries[0].content.text, /not stopped.*500/);
  assert.equal(chat.finished, 0);
});

test("an accepted prompt adds nothing to the chat", async (t) => {
  const { chat, say } = setup(t, () => Response.json({ ok: true }, { status: 202 }));
  await say("fix the title");
  assert.deepEqual(chat.entries, []);
  assert.equal(chat.finished, 0);
});
