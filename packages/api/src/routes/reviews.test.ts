import test from "node:test";
import assert from "node:assert/strict";
import { Hono } from "hono";
import { issueChangeRequestToken, type ProjectRecord } from "@slopkit/roast-providers";
import { createReviewRoutes } from "./review.js";
import { ReviewStore } from "../reviews.js";

const project: ProjectRecord = {
  id: "p1",
  provider: "gitlab",
  remoteUrl: "https://gitlab.example.com",
  remoteProjectId: "291",
  projectPath: "group/site",
  accessToken: "glpat-x",
  allowedOrigins: [],
  reviewSecret: "secret",
  routeMap: {},
  automationWebhookUrl: null,
  cursorBotUsername: "agentpol-bot",
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const store = {
  get: (id: string) => (id === "p1" ? project : null),
  getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
} as never;

function appWithPlugins(reviewStore: ReviewStore, resolvePlugins: () => unknown) {
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(store, reviewStore, { resolvePlugins: resolvePlugins as never }),
  );
  return app;
}

test("host-less create-change-request returns 409", async () => {
  const app = appWithPlugins(new ReviewStore(":memory:"), () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/create-change-request", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ meta: { projectId: "291", mrIid: "42" } }),
  });
  assert.equal(response.status, 409);
});

test("list reviews returns local reviews", async () => {
  const reviewStore = new ReviewStore(":memory:");
  reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42", title: "Hi" });
  const app = appWithPlugins(reviewStore, () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { reviews: unknown[] };
  assert.equal(body.reviews.length, 1);
});
