import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

function store() {
  const dir = mkdtempSync(join(tmpdir(), "roast-drafts-"));
  return new ReviewStore(join(dir, "test.db"));
}

test("drafts round-trip toolbar wire shape", async () => {
  const reviewStore = store();
  const app = new Hono();
  app.route("/v1", createReviewRoutes(fakeStore(), reviewStore));

  const token = issueChangeRequestToken("secret", "291", "42");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const put = await app.request("/v1/drafts", {
    method: "PUT",
    headers,
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      sessionId: "rs-1",
      comments: [
        {
          id: "c1",
          pagePath: "/",
          selector: "h1",
          comment: "draft body",
          outerHTML: "<h1>x</h1>",
        },
      ],
    }),
  });
  assert.equal(put.status, 200);

  const get = await app.request("/v1/drafts?projectId=291&mrIid=42&sessionId=rs-1", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(get.status, 200);
  const body = (await get.json()) as { comments: Array<{ comment: string }> };
  assert.equal(body.comments.length, 1);
  assert.equal(body.comments[0].comment, "draft body");
});

test("draft-created review appears in the project review list", async () => {
  const reviewStore = store();
  const app = new Hono();
  app.route("/v1", createReviewRoutes(fakeStore(), reviewStore));

  const token = issueChangeRequestToken("secret", "291", "42");
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  const put = await app.request("/v1/drafts", {
    method: "PUT",
    headers,
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      sessionId: "rs-1",
      comments: [{ id: "c1", pagePath: "/", selector: "h1", comment: "draft" }],
    }),
  });
  assert.equal(put.status, 200);

  const list = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(list.status, 200);
  const body = (await list.json()) as { reviews: unknown[] };
  assert.equal(body.reviews.length, 1);
});
