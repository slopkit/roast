import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken, type ProjectRecord } from "@slopkit/roast-providers";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ReviewStore } from "../reviews.js";
import { createReviewHub } from "../services/review-hub.js";
import { createAcpRoutes } from "./acp.js";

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
  app.route("/v1", createAcpRoutes({ store, reviewStore, hub, runtime }));
  return { app, reviewStore, review, prompts };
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
