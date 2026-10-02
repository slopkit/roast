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
