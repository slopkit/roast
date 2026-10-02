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

test("approve preserves stored branch and returns status additively", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const stored = reviewStore.upsertReview({
    projectId: "p1",
    changeRequestId: "42",
    branch: "feat/x",
  });
  reviewStore.setReviewAgentStatus(stored.id, "idle");
  reviewStore.setReviewAgentSessionId(stored.id, "sess-1");
  const hostStatus = {
    state: "opened",
    sha: "abc",
    approved: false,
    approvedByAgent: false,
    approvers: [],
    agentUsername: "agentpol-bot",
    webUrl: "https://gitlab.example.com/group/site/-/merge_requests/42",
    labels: [],
    pipeline: {
      id: 7,
      status: "success",
      webUrl: "",
      sha: "abc",
      createdAt: "2026-01-01T00:00:00.000Z",
      totalJobs: 1,
      finishedJobs: 1,
      runningJob: null,
    },
  };
  const app = appWithPlugins(reviewStore, () => ({
    sinks: [],
    host: {
      approve: async () => ({ approved: true }),
      merge: async () => ({}),
      list: async () => [],
      create: async () => ({}),
    },
    status: { fetch: async () => hostStatus },
    preview: {
      resolve: async () => ({
        previewUrl: null,
        status: null,
        deployed: false,
        mrUrl: "",
        branch: "feat/x",
        title: "",
        state: "opened",
      }),
    },
  }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/approve", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ meta: { projectId: "291", mrIid: "42" } }),
  });
  assert.equal(response.status, 200);
  const body = (await response.json()) as {
    review: { branch: string | null; agentStatus: string | null; agentSessionId: string | null };
    approval: unknown;
    mr: unknown;
    pipeline: unknown;
  };
  assert.equal(body.review.branch, "feat/x");
  assert.equal(body.review.agentStatus, "idle");
  assert.equal(body.review.agentSessionId, "sess-1");
  assert.ok(body.approval);
  assert.ok(body.mr);
  assert.ok(body.pipeline);
});

test("remove-comment merges client discussion id into sink refs", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const review = reviewStore.upsertReview({ projectId: "p1", changeRequestId: "42" });
  const [comment] = reviewStore.addComments(review.id, [
    { pagePath: "/", selector: "h1", body: "fix" },
  ]);
  const captured: Array<{ externalRefs: Array<{ kind: string; id: string }> }> = [];
  const app = appWithPlugins(reviewStore, () => ({
    sinks: [
      {
        deliver: async () => [],
        remove: async (
          _review: unknown,
          target: { externalRefs: Array<{ kind: string; id: string }> },
        ) => {
          captured.push(target);
        },
      },
    ],
  }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/remove-comment", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      meta: { projectId: "291", mrIid: "42" },
      item: { id: comment.id, discussionId: "d1" },
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(captured.length, 1);
  assert.ok(captured[0].externalRefs.some((ref) => ref.kind === "discussion" && ref.id === "d1"));
});

test("host-less issue-token returns 409 without creating a review", async () => {
  const reviewStore = new ReviewStore(":memory:");
  const app = appWithPlugins(reviewStore, () => ({ sinks: [] }));
  const token = issueChangeRequestToken("secret", "291", "42");
  const response = await app.request("/v1/issue-token", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ projectId: "291", mrIid: "42" }),
  });
  assert.equal(response.status, 409);
  const list = await app.request("/v1/reviews?projectId=291", {
    headers: { Authorization: `Bearer ${token}` },
  });
  assert.equal(list.status, 200);
  const body = (await list.json()) as { reviews: unknown[] };
  assert.equal(body.reviews.length, 0);
});
