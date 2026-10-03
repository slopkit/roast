import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken, type ProjectRecord } from "@slopkit/roast-providers";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "../services/review-hub.js";
import {
  authorizeReviewWs,
  createAcpRoutes,
  handleReviewWsMessage,
  reviewWsOpen,
} from "./acp.js";

const project: ProjectRecord = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-route-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const store = { get: (id: string) => (id === "p1" ? project : null), getByRemoteProjectId: (id: string) => (id === "291" ? project : null) } as never;
  const hub = createReviewHub();
  const prompts: Array<{ reviewId: string; text: string }> = [];
  const runtime = {
    async startTurn() {
      return { sessionId: "s1" };
    },
    async prompt(reviewId: string, text: string) {
      prompts.push({ reviewId, text });
      return { accepted: true };
    },
    async cancel() {},
  };
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const app = new Hono();
  const deps = { store, reviewStore, hub, runtime };
  app.route("/v1", createAcpRoutes(deps));
  return { app, deps, reviewStore, hub, review, prompts };
}

test("prompt route enqueues a turn for the review", async () => {
  const f = fixture();
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await f.app.request(`/v1/reviews/${f.review.id}/prompt`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "please fix" }),
  });
  assert.equal(response.status, 202);
  assert.deepEqual(f.prompts, [{ reviewId: f.review.id, text: "please fix" }]);
});

test("prompt route rejects a mismatched token", async () => {
  const f = fixture();
  const token = issueChangeRequestToken("secret", "291", "999");
  const response = await f.app.request(`/v1/reviews/${f.review.id}/prompt`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "x" }),
  });
  assert.equal(response.status, 403);
});

test("prompt route returns 409 when there is no ACP session", async () => {
  const dir = mkdtempSync(join(tmpdir(), "roast-acp-route-409-"));
  const reviewStore = new ReviewStore(join(dir, "test.db"));
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const store = {
    get: (id: string) => (id === "p1" ? project : null),
    getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
  } as never;
  const app = new Hono();
  app.route(
    "/v1",
    createAcpRoutes({
      store,
      reviewStore,
      hub: createReviewHub(),
      runtime: {
        async startTurn() {
          return { sessionId: "s1" };
        },
        async prompt() {
          throw new Error("No ACP session for review");
        },
        async cancel() {},
      },
    }),
  );
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request(`/v1/reviews/${review.id}/prompt`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ text: "x" }),
  });
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "No ACP session" });
});

test("authorizeReviewWs accepts a matching review token", () => {
  const f = fixture();
  const token = issueChangeRequestToken("secret", "291", "42");
  const result = authorizeReviewWs(f.deps, {
    projectId: "291",
    token,
    reviewId: f.review.id,
  });
  assert.deepEqual(result, { ok: true });
});

test("authorizeReviewWs rejects a wrong token", () => {
  const f = fixture();
  const token = issueChangeRequestToken("secret", "291", "999");
  const result = authorizeReviewWs(f.deps, {
    projectId: "291",
    token,
    reviewId: f.review.id,
  });
  assert.deepEqual(result, { ok: false, status: 403, error: "Token does not match change request" });
});

test("authorizeReviewWs rejects a nonexistent or mismatched review", () => {
  const f = fixture();
  const token = issueChangeRequestToken("secret", "291", "42");
  const missing = authorizeReviewWs(f.deps, {
    projectId: "291",
    token,
    reviewId: "does-not-exist",
  });
  assert.deepEqual(missing, { ok: false, status: 404, error: "Review not found" });

  const other = f.reviewStore.upsertReview({ projectId: "p2", changeRequestId: "42" });
  const mismatched = authorizeReviewWs(f.deps, {
    projectId: "291",
    token,
    reviewId: other.id,
  });
  assert.deepEqual(mismatched, { ok: false, status: 404, error: "Review not found" });
});

test("reviewWsOpen delivers the backlog then live messages and unsubscribes", () => {
  const f = fixture();
  f.reviewStore.appendSessionEvent(f.review.id, { n: 1 });
  f.reviewStore.appendSessionEvent(f.review.id, { n: 2 });
  const sent: string[] = [];
  const unsubscribe = reviewWsOpen(f.deps, f.review.id, (data) => sent.push(data));
  assert.deepEqual(
    sent.map((data) => JSON.parse(data)),
    [
      { type: "event", event: f.reviewStore.listSessionEvents(f.review.id)[0] },
      { type: "event", event: f.reviewStore.listSessionEvents(f.review.id)[1] },
    ],
  );

  f.hub.publish(f.review.id, { type: "status", state: "running" });
  assert.deepEqual(JSON.parse(sent[2]), { type: "status", state: "running" });

  unsubscribe();
  f.hub.publish(f.review.id, { type: "status", state: "idle" });
  assert.equal(sent.length, 3);
});

test("review websocket replies pong to a client ping", () => {
  const f = fixture();
  const sent: string[] = [];
  const socket = { send: (data: string) => sent.push(data), close() {} };
  handleReviewWsMessage(f.deps, f.review.id, socket, JSON.stringify({ type: "ping" }));
  assert.deepEqual(sent.map((data) => JSON.parse(data)), [{ type: "pong" }]);
});
