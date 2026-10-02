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

function fakeStore() {
  return {
    get: (id: string) => (id === "p1" ? project : null),
    getByRemoteProjectId: (id: string) => (id === "291" ? project : null),
  } as never;
}

test("submit persists canonical comments and calls sinks", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const delivered: unknown[] = [];
  const app = new Hono();
  const routes = createReviewRoutes(fakeStore(), reviewStore, {
    resolvePlugins: () => ({
      sinks: [
        {
          deliver: async (_review, comments) => {
            delivered.push(comments);
            return [{ plugin: "fake", ok: true }];
          },
          remove: async () => {},
        },
      ],
    }),
  });
  app.route("/v1", routes);

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    ok: boolean;
    review: { id: string };
    receipts: unknown[];
  };
  assert.equal(body.ok, true);
  assert.equal(delivered.length, 1);
  assert.equal(reviewStore.listComments(body.review.id).length, 1);
});

test("submit returns the submit-time baseline pipeline id", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  const routes = createReviewRoutes(fakeStore(), reviewStore, {
    resolvePlugins: () => ({
      sinks: [],
      status: {
        fetch: async () => ({
          state: "opened",
          sha: "abc",
          approved: false,
          approvedByAgent: false,
          approvers: [],
          agentUsername: "agentpol-bot",
          webUrl: "",
          labels: [],
          pipeline: {
            id: 7,
            status: "success",
            webUrl: "",
            sha: "abc",
            createdAt: "2026-01-01T00:00:00.000Z",
            totalJobs: 0,
            finishedJobs: 0,
            runningJob: null,
          },
        }),
      },
    }),
  });
  app.route("/v1", routes);

  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });

  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    baselinePipelineId: number | null;
    review: { baselinePipelineId: number | null };
  };
  assert.equal(body.baselinePipelineId, 7);
  assert.equal(body.review.baselinePipelineId, 7);
});

test("status derives phase from local comments with no host", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = new Hono();
  app.route(
    "/v1",
    createReviewRoutes(fakeStore(), reviewStore, {
      resolvePlugins: () => ({ sinks: [] }),
    }),
  );

  const token = issueChangeRequestToken("secret", "291", "42");
  const submit = await app.request("/v1/submit", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "fix" }],
    }),
  });
  assert.equal(submit.status, 200);

  const status = await app.request(
    "/v1/status?projectId=291&mrIid=42",
    { headers: { Authorization: `Bearer ${token}` } },
  );
  assert.equal(status.status, 200);
  const body = (await status.json()) as { phase: string; review: { items: unknown[] } };
  assert.equal(body.phase, "awaiting_changes");
  assert.equal(body.review.items.length, 1);
});
