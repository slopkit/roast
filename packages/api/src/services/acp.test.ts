import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AcpClient, AcpConnection, AcpSessionSpec } from "@slopkit/roast-providers";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "./review-hub.js";
import { createAcpRuntime } from "./acp.js";

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const hub = createReviewHub();
  const updates: Array<(u: unknown) => void> = [];
  let createSessionCalls = 0;
  const connection: AcpConnection = {
    async prompt() {
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    close() {},
  };
  const client: AcpClient = {
    async createSession() {
      createSessionCalls += 1;
      return { sessionId: "sess-1" };
    },
    async connect(_id, handlers) {
      updates.push(handlers.onUpdate);
      handlers.onStatus("open");
      return connection;
    },
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const runtime = createAcpRuntime({ reviewStore, hub, clientFor: () => client });
  const spec = {
    project: { remoteUrl: "https://git/repo.git" },
    review,
    settings: { baseUrl: "https://rig.test", token: "t", agent: "a" },
  } as unknown as AcpSessionSpec;
  return {
    reviewStore,
    hub,
    runtime,
    spec,
    review,
    updates,
    createSessionCalls: () => createSessionCalls,
  };
}

test("startTurn creates a session, persists it, and streams events", async () => {
  const f = fixture();
  const messages: unknown[] = [];
  f.hub.subscribe(f.review.id, (m) => messages.push(m));

  const { sessionId } = await f.runtime.startTurn(f.spec, "please fix");
  assert.equal(sessionId, "sess-1");
  assert.equal(f.reviewStore.getReview(f.review.id)!.agentSessionId, "sess-1");

  f.updates[0]({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "ok" } });
  const events = f.reviewStore.listSessionEvents(f.review.id);
  assert.equal(events.length, 1);
  assert.ok(messages.some((m) => (m as { type: string }).type === "event"));
});

test("prompt without a session rejects", async () => {
  const f = fixture();
  await assert.rejects(() => f.runtime.prompt(f.review.id, "hi"), /No ACP session/);
});

test("concurrent startTurn creates one session", async () => {
  const f = fixture();
  const [first, second] = await Promise.all([
    f.runtime.startTurn(f.spec, "one"),
    f.runtime.startTurn(f.spec, "two"),
  ]);
  assert.equal(f.createSessionCalls(), 1);
  assert.equal(first.sessionId, "sess-1");
  assert.equal(second.sessionId, first.sessionId);
});
